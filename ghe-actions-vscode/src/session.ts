import * as vscode from 'vscode';
import { ghPathSetting, pollIntervalMs, remoteName, repositoryOverride, zoneRules } from './config';
import { ActionsApi } from './gh/actionsApi';
import { GhClient, GhError } from './gh/ghClient';
import { currentBranch, resolveRepo, workspaceCwd } from './gh/repoResolver';
import { PendingDeployment, RepoRef, RunDetails, WorkflowRun, WorkflowSummary, Zone } from './gh/types';
import { classifyZone, fileNameOf } from './parser/workflowParser';
import { RunPoller } from './state/runPoller';

export interface ListedWorkflow extends WorkflowSummary {
  zone: Zone;
  fileName: string;
}

const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

export class GheSession implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  readonly poller: RunPoller;

  repo: RepoRef | undefined;
  authOk = false;
  authMessage = '';
  setupError = '';
  workflows: ListedWorkflow[] = [];
  runs: WorkflowRun[] = [];

  constructor(
    private readonly gh: GhClient,
    private readonly api: ActionsApi,
  ) {
    this.poller = new RunPoller(() => pollIntervalMs(), () => this.refreshRuns());
  }

  async reload(): Promise<void> {
    this.setupError = '';
    this.authMessage = '';
    try {
      await this.gh.resolvePath(ghPathSetting());
      this.repo = await resolveRepo({
        cwd: workspaceCwd(),
        remoteName: remoteName(),
        override: repositoryOverride(),
      });
      const auth = await this.api.authStatus(this.repo.host);
      this.authOk = auth.ok;
      this.authMessage = auth.message;
      if (!auth.ok) {
        this.workflows = [];
        this.runs = [];
        this.changed.fire();
        return;
      }
      await Promise.all([this.refreshWorkflows(), this.refreshRuns()]);
      this.poller.nudge();
    } catch (error) {
      this.authOk = false;
      this.workflows = [];
      this.runs = [];
      this.setupError = error instanceof Error ? error.message : String(error);
      this.changed.fire();
    }
  }

  async refreshWorkflows(): Promise<void> {
    if (!this.repo || !this.authOk) {
      return;
    }
    const rules = zoneRules();
    const rows = await this.api.listWorkflows(this.repo);
    this.workflows = rows.map((row) => {
      const fileName = fileNameOf(row.path);
      return { ...row, fileName, zone: classifyZone(fileName, row.name, rules) };
    });
    this.changed.fire();
  }

  async refreshRuns(): Promise<boolean> {
    if (!this.repo || !this.authOk) {
      return false;
    }
    try {
      this.runs = await this.api.listRuns(this.repo);
      this.changed.fire();
    } catch (error) {
      this.setupError = error instanceof GhError ? error.message : String(error);
      this.changed.fire();
      return false;
    }
    return this.runs.some((run) => ACTIVE.has(run.status));
  }

  waitingRuns(): WorkflowRun[] {
    return this.runs.filter((run) => run.status === 'waiting');
  }

  runningCount(): number {
    return this.runs.filter((run) => run.status === 'in_progress' || run.status === 'queued').length;
  }

  apiBranches(): Promise<string[]> {
    if (!this.repo) {
      return Promise.resolve([]);
    }
    return this.api.listBranches(this.repo);
  }

  fetchYaml(workflowPath: string, branch: string): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.fetchWorkflowYaml(this.repo, workflowPath, branch);
  }

  trigger(args: string[]): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.trigger(this.repo, args);
  }

  review(runId: number, environmentId: number, state: 'approved' | 'rejected', comment: string): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.reviewDeployment(this.repo, runId, environmentId, state, comment);
  }

  jobLog(jobId: number): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.jobLog(this.repo, jobId);
  }

  failedLog(runId: number): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.failedLog(this.repo, runId);
  }

  rerun(runId: number, failedOnly: boolean): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.rerun(this.repo, runId, failedOnly);
  }

  cancel(runId: number): Promise<string> {
    if (!this.repo) {
      return Promise.reject(new Error('仓库未就绪'));
    }
    return this.api.cancel(this.repo, runId);
  }

  async localOrDefaultBranch(): Promise<string> {
    if (!this.repo) {
      return 'main';
    }
    const cwd = workspaceCwd();
    const local = cwd ? await currentBranch(cwd) : undefined;
    const branches = await this.api.listBranches(this.repo);
    if (local && branches.includes(local)) {
      return local;
    }
    if (branches.length === 0) {
      return local || 'main';
    }
    try {
      const fallback = await this.api.defaultBranch(this.repo);
      if (branches.includes(fallback)) {
        return fallback;
      }
    } catch {
      /* use the first remote branch */
    }
    return branches[0];
  }

  async openWatch(runId: number): Promise<void> {
    if (!this.repo) {
      return;
    }
    const gh = await this.gh.resolvePath(ghPathSetting());
    const existing = vscode.window.terminals.find((term) => term.name === 'GHE Actions Watch');
    const terminal = existing ?? vscode.window.createTerminal({ name: 'GHE Actions Watch', cwd: workspaceCwd() });
    terminal.show();
    terminal.sendText(`${shellQuote(gh)} run watch ${runId} -R ${shellQuote(this.repo.fullRepo)} --exit-status`);
  }

  async openLogin(): Promise<void> {
    const host = this.repo?.host;
    if (!host) {
      void vscode.window.showErrorMessage(this.setupError || '还没有解析出 GHE host');
      return;
    }
    const gh = await this.gh.resolvePath(ghPathSetting());
    const terminal = vscode.window.createTerminal({ name: 'GHE Actions Login', cwd: workspaceCwd() });
    terminal.show();
    terminal.sendText(`${shellQuote(gh)} auth login --hostname ${shellQuote(host)}`);
  }

  async viewRun(runId: number): Promise<RunDetails> {
    if (!this.repo) {
      throw new Error('仓库未就绪');
    }
    return this.api.viewRun(this.repo, runId);
  }

  pending(runId: number): Promise<PendingDeployment[]> {
    if (!this.repo) {
      return Promise.resolve([]);
    }
    return this.api.pendingDeployments(this.repo, runId);
  }

  dispose(): void {
    this.poller.dispose();
    this.changed.dispose();
  }
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@\\=-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

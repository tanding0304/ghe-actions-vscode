import * as vscode from 'vscode';
import { WorkflowJob, WorkflowRun } from '../gh/types';
import { GheSession } from '../session';

type Node = RunNode | JobNode | MessageNode;

class RunNode extends vscode.TreeItem {
  constructor(readonly run: WorkflowRun, readonly waiting: boolean) {
    super(run.displayTitle || run.workflowName, vscode.TreeItemCollapsibleState.Collapsed);
    this.description = `${run.status}${run.conclusion ? `/${run.conclusion}` : ''} · ${run.headBranch}`;
    this.contextValue = 'run';
    this.tooltip = `${run.workflowName}\n${run.url}`;
    this.iconPath = new vscode.ThemeIcon(iconFor(run.status, run.conclusion));
    this.command = { command: 'gheActions.openRun', title: 'View Details', arguments: [run] };
  }
}

class JobNode extends vscode.TreeItem {
  constructor(readonly run: WorkflowRun, job: WorkflowJob) {
    super(job.name, vscode.TreeItemCollapsibleState.None);
    const duration = formatDuration(job.startedAt, job.completedAt);
    this.description = `${job.conclusion || job.status}${duration ? ` · ${duration}` : ''}`;
    this.contextValue = 'job';
    this.iconPath = new vscode.ThemeIcon(iconFor(job.status, job.conclusion));
  }
}

class MessageNode extends vscode.TreeItem {
  constructor(label: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
  }
}

export class RunsTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly jobs = new Map<number, WorkflowJob[]>();

  constructor(private readonly session: GheSession, private readonly waitingOnly: boolean) {
    session.onDidChange(() => {
      this.jobs.clear();
      this.changed.fire(undefined);
    });
  }

  getTreeItem(element: Node): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: Node): Promise<Node[]> {
    if (!this.session.authOk) {
      return this.waitingOnly ? [] : [new MessageNode(this.session.setupError || '尚未连接 GHE')];
    }
    if (element instanceof RunNode) {
      const cached = this.jobs.get(element.run.databaseId);
      const jobs = cached ?? await this.loadJobs(element.run.databaseId);
      return jobs.map((job) => new JobNode(element.run, job));
    }
    const runs = this.waitingOnly ? this.session.waitingRuns() : this.session.runs;
    if (runs.length === 0) {
      return [new MessageNode(this.waitingOnly ? '没有待审批任务' : '没有近期运行')];
    }
    return runs.map((run) => new RunNode(run, this.waitingOnly));
  }

  private async loadJobs(runId: number): Promise<WorkflowJob[]> {
    try {
      const details = await this.session.viewRun(runId);
      this.jobs.set(runId, details.jobs);
      return details.jobs;
    } catch {
      return [];
    }
  }
}

export function runFromUnknown(value: unknown): WorkflowRun | undefined {
  if (value instanceof RunNode) {
    return value.run;
  }
  if (value instanceof JobNode) {
    return value.run;
  }
  if (value && typeof value === 'object' && 'databaseId' in value) {
    return value as WorkflowRun;
  }
  return undefined;
}

function iconFor(status: string, conclusion: string | null): string {
  if (status === 'waiting') return 'shield';
  if (status === 'in_progress' || status === 'queued') return 'sync~spin';
  if (conclusion === 'success') return 'pass';
  if (conclusion === 'failure') return 'error';
  if (conclusion === 'cancelled') return 'circle-slash';
  return 'circle-outline';
}

function formatDuration(started?: string | null, completed?: string | null): string {
  if (!started) return '';
  const end = completed ? Date.parse(completed) : Date.now();
  const start = Date.parse(started);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  const seconds = Math.round((end - start) / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

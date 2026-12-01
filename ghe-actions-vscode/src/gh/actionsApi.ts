import { GhClient, GhError } from './ghClient';
import {
  PendingDeployment,
  RepoRef,
  RunDetails,
  WorkflowRun,
  WorkflowSummary,
} from './types';

export class ActionsApi {
  constructor(
    private readonly gh: GhClient,
    private readonly pathSetting: () => string,
    private readonly cwd: () => string | undefined,
  ) {}

  version(): Promise<string> {
    return this.text(['--version']);
  }

  async authStatus(host: string): Promise<{ ok: boolean; message: string }> {
    try {
      const text = await this.text(['auth', 'status', '--hostname', host]);
      const scopes = text.match(/Token scopes:\s*(.*)/i)?.[1] ?? '';
      if (scopes && !/\bworkflow\b/.test(scopes)) {
        return { ok: false, message: `已登录 ${host}，但 token scopes 不含 workflow。\n${text}` };
      }
      return { ok: true, message: text };
    } catch (error) {
      const message = error instanceof GhError ? error.message : String(error);
      return { ok: false, message };
    }
  }

  async listWorkflows(repo: RepoRef): Promise<WorkflowSummary[]> {
    const rows = await this.json<WorkflowSummary[]>([
      'workflow', 'list', '-R', repo.fullRepo, '--json', 'id,name,path,state',
    ]);
    return rows.filter((row) => row.state === 'active');
  }

  async listBranches(repo: RepoRef): Promise<string[]> {
    const result = await this.text([
      'api', '--hostname', repo.host, '--paginate',
      `repos/${repo.owner}/${repo.repo}/branches?per_page=100`,
      '--jq', '.[].name',
    ]);
    return result.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  async defaultBranch(repo: RepoRef): Promise<string> {
    const name = await this.text([
      'api', '--hostname', repo.host,
      `repos/${repo.owner}/${repo.repo}`,
      '--jq', '.default_branch',
    ]);
    return name.trim();
  }

  fetchWorkflowYaml(repo: RepoRef, workflowPath: string, branch: string): Promise<string> {
    const ref = encodeURIComponent(branch);
    const path = workflowPath.split('/').map(encodeURIComponent).join('/');
    return this.text([
      'api', '--hostname', repo.host,
      '-H', 'Accept: application/vnd.github.raw',
      `repos/${repo.owner}/${repo.repo}/contents/${path}?ref=${ref}`,
    ], 60_000);
  }

  trigger(repo: RepoRef, args: string[]): Promise<string> {
    return this.text(args);
  }

  listRuns(repo: RepoRef): Promise<WorkflowRun[]> {
    return this.json<WorkflowRun[]>([
      'run', 'list', '-R', repo.fullRepo, '--limit', '25',
      '--json', 'databaseId,displayTitle,workflowName,status,conclusion,headBranch,event,createdAt,url',
    ]);
  }

  viewRun(repo: RepoRef, runId: number): Promise<RunDetails> {
    return this.json<RunDetails>([
      'run', 'view', String(runId), '-R', repo.fullRepo,
      '--json', 'databaseId,status,conclusion,jobs,url,headBranch,displayTitle',
    ]);
  }

  jobLog(repo: RepoRef, jobId: number): Promise<string> {
    return this.text(['run', 'view', '-R', repo.fullRepo, '--job', String(jobId), '--log'], 120_000);
  }

  failedLog(repo: RepoRef, runId: number): Promise<string> {
    return this.text(['run', 'view', String(runId), '-R', repo.fullRepo, '--log-failed'], 120_000);
  }

  pendingDeployments(repo: RepoRef, runId: number): Promise<PendingDeployment[]> {
    return this.json<PendingDeployment[]>([
      'api', '--hostname', repo.host,
      `repos/${repo.owner}/${repo.repo}/actions/runs/${runId}/pending_deployments`,
    ]);
  }

  reviewDeployment(repo: RepoRef, runId: number, environmentId: number, state: 'approved' | 'rejected', comment: string): Promise<string> {
    return this.text([
      'api', '--hostname', repo.host, '--method', 'POST',
      `repos/${repo.owner}/${repo.repo}/actions/runs/${runId}/pending_deployments`,
      '-F', `environment_ids[]=${environmentId}`,
      '-f', `state=${state}`,
      '-f', `comment=${comment}`,
    ]);
  }

  rerun(repo: RepoRef, runId: number, failedOnly: boolean): Promise<string> {
    const args = ['run', 'rerun', String(runId), '-R', repo.fullRepo];
    if (failedOnly) {
      args.push('--failed');
    }
    return this.text(args);
  }

  cancel(repo: RepoRef, runId: number): Promise<string> {
    return this.text(['run', 'cancel', String(runId), '-R', repo.fullRepo]);
  }

  private async text(args: string[], timeoutMs = 60_000): Promise<string> {
    const result = await this.gh.exec(args, {
      cwd: this.cwd(),
      timeoutMs,
      configuredPath: this.pathSetting(),
    });
    return result.stdout;
  }

  private json<T>(args: string[]): Promise<T> {
    return this.gh.execJson<T>(args, {
      cwd: this.cwd(),
      configuredPath: this.pathSetting(),
    });
  }
}

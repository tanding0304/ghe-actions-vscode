import * as vscode from 'vscode';
import { GhError } from '../gh/ghClient';
import { PendingDeployment, RunDetails, WorkflowRun } from '../gh/types';
import { extractPreview, pickPreviewJob, reviewerLogins } from '../parser/previewExtractor';
import { GheSession } from '../session';
import { webviewHtml } from './html';

interface PanelMessage {
  type: string;
  jobId?: number;
  value?: boolean;
  comment?: string;
  text?: string;
}

export class RunDetailPanel {
  private readonly panel: vscode.WebviewPanel;
  private disposed = false;
  private details: RunDetails | undefined;
  private pending: PendingDeployment[] = [];
  private selectedJobId = 0;
  private failedOnly = false;
  private log = '';
  private comment = '';
  private error = '';
  private preview: ReturnType<typeof extractPreview> = null;
  private followTimer: NodeJS.Timeout | undefined;
  private loading = false;

  private constructor(
    extensionUri: vscode.Uri,
    private readonly session: GheSession,
    private readonly runId: number,
    private readonly listed: WorkflowRun | undefined,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      'gheActions.run',
      listed?.displayTitle || `Run ${runId}`,
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    this.panel.webview.html = webviewHtml(this.panel.webview, extensionUri, 'runDetail.js');
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.followTimer) {
        clearTimeout(this.followTimer);
      }
    });
    this.panel.webview.onDidReceiveMessage((message: PanelMessage) => void this.onMessage(message));
  }

  static show(extensionUri: vscode.Uri, session: GheSession, run: WorkflowRun): RunDetailPanel {
    return new RunDetailPanel(extensionUri, session, run.databaseId, run);
  }

  private async onMessage(message: PanelMessage): Promise<void> {
    if (message.type === 'ready' || message.type === 'refresh') {
      await this.load();
      return;
    }
    if (message.type === 'selectJob' && message.jobId) {
      this.failedOnly = false;
      this.selectedJobId = message.jobId;
      await this.loadLog();
      this.post();
      return;
    }
    if (message.type === 'toggleFailed') {
      this.failedOnly = Boolean(message.value);
      await this.loadLog();
      this.post();
      return;
    }
    if (message.type === 'copyLog' && message.text != null) {
      await vscode.env.clipboard.writeText(message.text);
      return;
    }
    if (message.type === 'openWeb') {
      const url = this.details?.url || this.listed?.url;
      if (url) {
        await vscode.env.openExternal(vscode.Uri.parse(url));
      }
      return;
    }
    if (message.type === 'rerun' || message.type === 'rerunFailed') {
      await this.session.rerun(this.runId, message.type === 'rerunFailed');
      this.session.poller.nudge();
      await this.session.refreshRuns();
      await this.load();
      return;
    }
    if (message.type === 'cancel') {
      const choice = await vscode.window.showWarningMessage(`取消 Run ${this.runId}？`, { modal: true }, '取消运行');
      if (choice === '取消运行') {
        await this.session.cancel(this.runId);
        this.session.poller.nudge();
        await this.load();
      }
      return;
    }
    if (message.type === 'approve' || message.type === 'reject') {
      await this.review(message.type === 'approve' ? 'approved' : 'rejected', message.comment ?? '');
    }
  }

  private async load(): Promise<void> {
    if (this.loading || this.disposed) {
      return;
    }
    this.loading = true;
    try {
      this.error = '';
      const [details, pending] = await Promise.all([
        this.session.viewRun(this.runId),
        this.session.pending(this.runId).catch(() => [] as PendingDeployment[]),
      ]);
      this.details = details;
      this.pending = pending;
      const previewJob = pickPreviewJob(details.jobs);
      if (details.status === 'waiting' && previewJob) {
        const raw = await this.session.jobLog(previewJob.databaseId);
        this.preview = extractPreview(raw);
      }
      if (!this.selectedJobId || !details.jobs.some((job) => job.databaseId === this.selectedJobId)) {
        const failed = details.jobs.find((job) => job.conclusion === 'failure');
        this.selectedJobId = failed?.databaseId || previewJob?.databaseId || details.jobs[0]?.databaseId || 0;
      }
      await this.loadLog();
    } catch (error) {
      this.error = error instanceof GhError ? error.message : String(error);
    } finally {
      this.loading = false;
    }
    this.post();
    this.scheduleFollow();
  }

  private scheduleFollow(): void {
    if (this.followTimer) {
      clearTimeout(this.followTimer);
      this.followTimer = undefined;
    }
    const status = this.details?.status;
    const live = status === 'queued' || status === 'in_progress' || status === 'waiting' || status === 'pending' || status === 'requested';
    if (!live || this.disposed) {
      return;
    }
    this.followTimer = setTimeout(() => void this.load(), 4000);
  }

  private async selectFollowUpJob(): Promise<void> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const details = await this.session.viewRun(this.runId);
      this.details = details;
      const jobs = details.jobs;
      const active = jobs.find((job) =>
        (job.status === 'in_progress' || job.status === 'queued') && !/approv/i.test(job.name));
      const named = [...jobs].reverse().find((job) =>
        /deploy|apply|execute/i.test(job.name) && job.status !== 'skipped' && job.conclusion !== 'skipped');
      const job = active ?? (attempt > 2 ? named : undefined);
      if (job) {
        this.selectedJobId = job.databaseId;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  private async loadLog(): Promise<void> {
    if (!this.selectedJobId && !this.failedOnly) {
      this.log = '';
      return;
    }
    try {
      this.log = this.failedOnly
        ? await this.session.failedLog(this.runId)
        : await this.session.jobLog(this.selectedJobId);
    } catch (error) {
      this.log = error instanceof Error ? error.message : String(error);
    }
  }

  private async review(state: 'approved' | 'rejected', comment: string): Promise<void> {
    const target = this.pending.find((item) => item.current_user_can_approve) ?? this.pending[0];
    if (!target) {
      void vscode.window.showWarningMessage('没有待审批的 environment');
      return;
    }
    if (!target.current_user_can_approve) {
      void vscode.window.showWarningMessage('当前账号不能审批这个 environment');
      return;
    }
    try {
      await this.session.review(this.runId, target.environment.id, state, comment);
      this.comment = comment;
      this.session.poller.nudge();
      await this.session.refreshRuns();
      if (state === 'approved') {
        this.pending = [];
        this.preview = null;
        await this.selectFollowUpJob();
        this.panel.reveal();
      }
      await this.load();
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  private post(): void {
    if (this.disposed) {
      return;
    }
    const canApprove = this.pending.some((item) => item.current_user_can_approve);
    const reviewers = this.pending.flatMap((item) => reviewerLogins(item.reviewers));
    const run = this.details
      ? {
          databaseId: this.details.databaseId,
          displayTitle: this.details.displayTitle,
          headBranch: this.details.headBranch,
          status: this.details.status,
          conclusion: this.details.conclusion,
          workflowName: this.listed?.workflowName,
          url: this.details.url,
        }
      : this.listed;
    void this.panel.webview.postMessage({
      run,
      workflowName: this.listed?.workflowName,
      jobs: this.details?.jobs ?? [],
      selectedJobId: this.selectedJobId,
      failedOnly: this.failedOnly,
      log: this.log,
      pending: this.pending,
      preview: this.preview,
      canApprove,
      reviewers,
      comment: this.comment,
      error: this.error,
      runUrl: this.details?.url || this.listed?.url,
    });
  }
}

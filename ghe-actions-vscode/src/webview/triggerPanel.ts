import * as vscode from 'vscode';
import { ghPathSetting, zoneRules } from '../config';
import { GhError } from '../gh/ghClient';
import { ParsedWorkflow, RepoRef } from '../gh/types';
import { buildRunArgs, isDangerousTrigger, parseWorkflowYaml, requiredConfirmWord } from '../parser/workflowParser';
import { GheSession, ListedWorkflow } from '../session';
import { HistoryStore } from '../state/historyStore';
import { YamlCache } from '../state/yamlCache';
import { webviewHtml } from './html';
import { RunDetailPanel } from './runDetailPanel';

interface PanelMessage {
  type: string;
  ref?: string;
  inputs?: Record<string, string>;
  watch?: boolean;
  command?: string;
  index?: number;
}

export class TriggerPanel {
  private readonly panel: vscode.WebviewPanel;
  private disposed = false;
  private ref = '';
  private values: Record<string, string> = {};
  private parsed: ParsedWorkflow | undefined;
  private branches: string[] = [];
  private error = '';

  private constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly session: GheSession,
    private readonly history: HistoryStore,
    private readonly cache: YamlCache,
    private readonly workflow: ListedWorkflow,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      'gheActions.trigger',
      workflow.name,
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    this.panel.webview.html = webviewHtml(this.panel.webview, extensionUri, 'trigger.js');
    this.panel.onDidDispose(() => { this.disposed = true; });
    this.panel.webview.onDidReceiveMessage((message: PanelMessage) => void this.onMessage(message));
  }

  static show(
    extensionUri: vscode.Uri,
    session: GheSession,
    history: HistoryStore,
    cache: YamlCache,
    workflow: ListedWorkflow,
  ): TriggerPanel {
    return new TriggerPanel(extensionUri, session, history, cache, workflow);
  }

  private async onMessage(message: PanelMessage): Promise<void> {
    if (message.type === 'ready') {
      await this.load(undefined, false);
      return;
    }
    if (message.type === 'setRef' && message.ref) {
      this.values = message.inputs ?? this.values;
      await this.load(message.ref, false);
      return;
    }
    if (message.type === 'refresh') {
      await this.load(this.ref, true);
      return;
    }
    if (message.type === 'copy' && message.command) {
      await vscode.env.clipboard.writeText(message.command);
      void vscode.window.showInformationMessage('已复制 gh workflow run 命令');
      return;
    }
    if (message.type === 'submit' && message.ref && message.inputs) {
      await this.submit(message.ref, message.inputs, Boolean(message.watch));
    }
  }

  private async load(ref: string | undefined, force: boolean): Promise<void> {
    const repo = this.session.repo;
    if (!repo) {
      return;
    }
    try {
      if (!this.branches.length) {
        this.branches = await this.session.apiBranches();
      }
      this.ref = ref || this.ref || await this.session.localOrDefaultBranch();
      if (!this.branches.includes(this.ref)) {
        this.branches = [this.ref, ...this.branches];
      }
      const key = YamlCache.key(repo.fullRepo, this.workflow.path, this.ref);
      if (force) {
        this.cache.delete(key);
      }
      let cached = this.cache.get(key);
      if (!cached) {
        const raw = await this.session.fetchYaml(this.workflow.path, this.ref);
        const parsed = parseWorkflowYaml(raw, this.workflow.path, zoneRules());
        cached = { raw, parsed };
        this.cache.set(key, cached);
      }
      this.parsed = cached.parsed;
      this.error = cached.parsed.hasDispatch ? '' : '所选分支没有 workflow_dispatch';
      const next: Record<string, string> = {};
      for (const input of cached.parsed.inputs) {
        next[input.name] = this.values[input.name] ?? input.defaultValue;
      }
      this.values = next;
    } catch (error) {
      this.parsed = undefined;
      this.error = error instanceof GhError ? error.message : String(error);
    }
    this.post(repo);
  }

  private post(repo: RepoRef): void {
    if (this.disposed) {
      return;
    }
    const parsed = this.parsed;
    void this.panel.webview.postMessage({
      name: this.workflow.name,
      fileName: this.workflow.fileName,
      fullRepo: repo.fullRepo,
      ghPath: ghPathSetting() || 'gh',
      zone: parsed?.zone ?? this.workflow.zone,
      ref: this.ref,
      branches: this.branches,
      inputs: parsed?.inputs ?? [],
      values: this.values,
      hasDispatch: parsed?.hasDispatch ?? false,
      requiresApproval: parsed?.requiresApproval ?? false,
      history: this.history.list(repo.fullRepo, this.workflow.fileName),
      error: this.error,
    });
  }

  private async submit(ref: string, inputs: Record<string, string>, watch: boolean): Promise<void> {
    const repo = this.session.repo;
    const parsed = this.parsed;
    if (!repo || !parsed || !parsed.hasDispatch) {
      return;
    }
    const word = requiredConfirmWord(parsed, inputs);
    if (word && inputs.confirm !== word) {
      void vscode.window.showWarningMessage(`confirm 必须填写 ${word}`);
      return;
    }
    if (isDangerousTrigger(parsed, inputs)) {
      const reason = parsed.zone === 'danger' ? '销毁' : inputs.command === 'delete' ? '删除' : 'prod';
      const choice = await vscode.window.showWarningMessage(
        `即将对 ${parsed.name} 执行${reason}操作（${inputs.environment || inputs.command || ref}）。确认触发？`,
        { modal: true },
        '确认触发',
      );
      if (choice !== '确认触发') {
        return;
      }
    }
    try {
      const before = new Set(this.session.runs.map((item) => item.databaseId));
      await this.session.trigger(buildRunArgs({
        fileName: parsed.fileName,
        fullRepo: repo.fullRepo,
        ref,
        workflow: parsed,
        inputs,
      }));
      await this.history.push(repo.fullRepo, parsed.fileName, {
        ref,
        inputs,
        at: new Date().toISOString().slice(0, 16).replace('T', ' '),
      });
      const run = await this.waitForRun(parsed.name, ref, before);
      this.session.poller.nudge();
      if (run) {
        RunDetailPanel.show(this.extensionUri, this.session, run);
        if (watch) {
          await this.session.openWatch(run.databaseId);
        }
      } else {
        void vscode.window.showInformationMessage(`已触发 ${parsed.name}，运行记录还没出现`);
      }
      this.values = inputs;
      this.post(repo);
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  private async waitForRun(workflowName: string, ref: string, before: Set<number>) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await this.session.refreshRuns();
      const created = this.session.runs.find((item) =>
        !before.has(item.databaseId) && item.workflowName === workflowName && item.headBranch === ref);
      if (created) {
        return created;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return undefined;
  }
}

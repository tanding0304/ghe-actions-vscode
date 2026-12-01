import * as vscode from 'vscode';
import { ghPathSetting, remoteName } from './config';
import { ActionsApi } from './gh/actionsApi';
import { GhClient } from './gh/ghClient';
import { listRemotes, workspaceCwd } from './gh/repoResolver';
import { GheSession } from './session';
import { HistoryStore } from './state/historyStore';
import { YamlCache } from './state/yamlCache';
import { StatusBar } from './views/statusBar';
import { runFromUnknown, RunsTree } from './views/runsTree';
import { workflowFromUnknown, WorkflowsTree } from './views/workflowsTree';
import { RunDetailPanel } from './webview/runDetailPanel';
import { TriggerPanel } from './webview/triggerPanel';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('GHE Actions');
  const gh = new GhClient(output);
  const api = new ActionsApi(gh, ghPathSetting, workspaceCwd);
  const session = new GheSession(gh, api);
  const history = new HistoryStore(context.workspaceState);
  const cache = new YamlCache();
  const workflows = new WorkflowsTree(session);
  const runs = new RunsTree(session, false);
  const approvals = new RunsTree(session, true);
  const status = new StatusBar(session);

  context.subscriptions.push(output, session, status);
  context.subscriptions.push(vscode.window.registerTreeDataProvider('gheActions.workflows', workflows));
  context.subscriptions.push(vscode.window.registerTreeDataProvider('gheActions.runs', runs));
  context.subscriptions.push(vscode.window.registerTreeDataProvider('gheActions.approvals', approvals));

  const openRun = (value: unknown) => {
    const run = runFromUnknown(value) ?? session.runs.find((item) => item.databaseId === Number(value));
    if (run) {
      RunDetailPanel.show(context.extensionUri, session, run);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('gheActions.refresh', async () => {
      gh.invalidatePath();
      await session.reload();
      session.poller.nudge();
    }),
    vscode.commands.registerCommand('gheActions.login', () => session.openLogin()),
    vscode.commands.registerCommand('gheActions.focusApprovals', () =>
      vscode.commands.executeCommand('gheActions.approvals.focus')),
    vscode.commands.registerCommand('gheActions.selectRemote', () => pickRemote()),
    vscode.commands.registerCommand('gheActions.openTrigger', (value: unknown) => {
      const workflow = workflowFromUnknown(value);
      if (workflow) {
        TriggerPanel.show(context.extensionUri, session, history, cache, workflow);
      }
    }),
    vscode.commands.registerCommand('gheActions.openRun', openRun),
    vscode.commands.registerCommand('gheActions.watchRun', async (value: unknown) => {
      const run = runFromUnknown(value);
      if (run) await session.openWatch(run.databaseId);
    }),
    vscode.commands.registerCommand('gheActions.rerun', async (value: unknown) => {
      const run = runFromUnknown(value);
      if (!run) return;
      await session.rerun(run.databaseId, false);
      session.poller.nudge();
    }),
    vscode.commands.registerCommand('gheActions.rerunFailed', async (value: unknown) => {
      const run = runFromUnknown(value);
      if (!run) return;
      await session.rerun(run.databaseId, true);
      session.poller.nudge();
    }),
    vscode.commands.registerCommand('gheActions.cancelRun', async (value: unknown) => {
      const run = runFromUnknown(value);
      if (!run) return;
      const choice = await vscode.window.showWarningMessage(`取消 Run ${run.databaseId}？`, { modal: true }, '取消运行');
      if (choice === '取消运行') {
        await session.cancel(run.databaseId);
        session.poller.nudge();
      }
    }),
    vscode.commands.registerCommand('gheActions.openWeb', async (value: unknown) => {
      const run = runFromUnknown(value);
      if (run?.url) await vscode.env.openExternal(vscode.Uri.parse(run.url));
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('gheActions')) {
        gh.invalidatePath();
        void session.reload();
      }
    }),
  );

  session.poller.start();
  await session.reload();
}

export function deactivate(): void {
  /* disposables are registered on the extension context */
}

async function pickRemote(): Promise<void> {
  const cwd = workspaceCwd();
  if (!cwd) {
    void vscode.window.showErrorMessage('没有打开工作区');
    return;
  }
  const remotes = await listRemotes(cwd);
  if (remotes.length === 0) {
    void vscode.window.showErrorMessage('当前仓库没有 git remote');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    remotes.map((remote) => ({ label: remote.name, description: remote.url })),
    { placeHolder: `当前 remote: ${remoteName()}` },
  );
  if (!picked) {
    return;
  }
  await vscode.workspace.getConfiguration('gheActions').update('remote', picked.label, vscode.ConfigurationTarget.Workspace);
}

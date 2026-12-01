import * as vscode from 'vscode';
import { GheSession } from '../session';

export class StatusBar implements vscode.Disposable {
  private readonly host: vscode.StatusBarItem;
  private readonly pending: vscode.StatusBarItem;
  private readonly running: vscode.StatusBarItem;

  constructor(private readonly session: GheSession) {
    this.host = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.pending = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
    this.running = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 98);
    this.pending.command = 'gheActions.focusApprovals';
    this.host.command = 'gheActions.selectRemote';
    session.onDidChange(() => this.render());
    this.render();
  }

  private render(): void {
    const repo = this.session.repo;
    this.host.text = repo ? `$(github) ${repo.host}` : '$(github) GHE';
    this.host.tooltip = repo ? repo.fullRepo : this.session.setupError || 'GHE Actions';
    this.host.show();

    const waiting = this.session.waitingRuns().length;
    this.pending.text = `$(shield) ${waiting} 个待审批`;
    this.pending.show();

    const running = this.session.runningCount();
    if (running > 0) {
      this.running.text = `$(sync~spin) ${running} 运行中`;
      this.running.show();
    } else {
      this.running.hide();
    }
  }

  dispose(): void {
    this.host.dispose();
    this.pending.dispose();
    this.running.dispose();
  }
}

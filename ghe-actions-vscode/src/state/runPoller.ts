import * as vscode from 'vscode';

/** Polls only while the window is focused and the tick reports active runs. */
export class RunPoller implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly intervalMs: () => number,
    private readonly tick: () => Promise<boolean>,
  ) {}

  start(): void {
    this.subscriptions.push(vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        this.nudge();
      } else {
        this.clear();
      }
    }));
    this.nudge();
  }

  nudge(): void {
    if (!vscode.window.state.focused) {
      return;
    }
    if (this.timer || this.running) {
      return;
    }
    void this.loop();
  }

  dispose(): void {
    this.clear();
    for (const item of this.subscriptions) {
      item.dispose();
    }
  }

  private clear(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async loop(): Promise<void> {
    if (this.running || !vscode.window.state.focused) {
      return;
    }
    this.running = true;
    let active = false;
    try {
      active = await this.tick();
    } catch {
      active = false;
    } finally {
      this.running = false;
    }
    this.clear();
    if (active && vscode.window.state.focused) {
      this.timer = setTimeout(() => void this.loop(), this.intervalMs());
    }
  }
}

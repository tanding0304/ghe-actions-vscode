import * as vscode from 'vscode';

export interface HistoryEntry {
  ref: string;
  inputs: Record<string, string>;
  at: string;
}

const KEY = 'gheActions.triggerHistory';

export class HistoryStore {
  constructor(private readonly state: vscode.Memento) {}

  list(fullRepo: string, fileName: string): HistoryEntry[] {
    const all = this.state.get<Record<string, HistoryEntry[]>>(KEY) ?? {};
    return all[this.key(fullRepo, fileName)] ?? [];
  }

  async push(fullRepo: string, fileName: string, entry: HistoryEntry): Promise<void> {
    const all = { ...(this.state.get<Record<string, HistoryEntry[]>>(KEY) ?? {}) };
    const id = this.key(fullRepo, fileName);
    const signature = JSON.stringify({ ref: entry.ref, inputs: entry.inputs });
    const previous = (all[id] ?? []).filter((item) => JSON.stringify({ ref: item.ref, inputs: item.inputs }) !== signature);
    all[id] = [entry, ...previous].slice(0, 5);
    await this.state.update(KEY, all);
  }

  private key(fullRepo: string, fileName: string): string {
    return `${fullRepo}::${fileName}`;
  }
}

import { ParsedWorkflow } from '../gh/types';

interface Entry {
  parsed: ParsedWorkflow;
  raw: string;
}

export class YamlCache {
  private readonly entries = new Map<string, Entry>();

  get(key: string): Entry | undefined {
    return this.entries.get(key);
  }

  set(key: string, entry: Entry): void {
    this.entries.set(key, entry);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  static key(fullRepo: string, workflowPath: string, branch: string): string {
    return `${fullRepo}::${workflowPath}::${branch}`;
  }
}

import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { parseGitRemote, parseRepositoryOverride } from './repoUrl';
import { RepoRef } from './types';

export { parseGitRemote, parseRepositoryOverride };

export async function listRemotes(cwd: string): Promise<Array<{ name: string; url: string }>> {
  const stdout = await git(cwd, ['remote', '-v']);
  const remotes = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const match = line.match(/^(\S+)\s+(\S+)\s+\(fetch\)$/);
    if (match) {
      remotes.set(match[1], match[2]);
    }
  }
  return [...remotes.entries()].map(([name, url]) => ({ name, url }));
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  try {
    const name = (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    return name && name !== 'HEAD' ? name : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveRepo(options: {
  cwd: string | undefined;
  remoteName: string;
  override: string;
}): Promise<RepoRef> {
  const overridden = options.override ? parseRepositoryOverride(options.override) : undefined;
  if (overridden) {
    return { ...overridden, remoteName: 'override' };
  }
  if (!options.cwd) {
    throw new Error('没有打开工作区，也没有配置 gheActions.repository');
  }
  const remotes = await listRemotes(options.cwd);
  const chosen = remotes.find((remote) => remote.name === options.remoteName) ?? remotes[0];
  if (!chosen) {
    throw new Error('当前仓库没有 git remote');
  }
  const parsed = parseGitRemote(chosen.url);
  if (!parsed) {
    throw new Error(`无法解析 remote ${chosen.name}: ${chosen.url}`);
  }
  return { ...parsed, remoteName: chosen.name };
}

export function workspaceCwd(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: 15_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message)));
        return;
      }
      resolve(String(stdout));
    });
  });
}

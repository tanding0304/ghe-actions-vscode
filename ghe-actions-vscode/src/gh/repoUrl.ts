import { RepoRef } from './types';

export function parseGitRemote(url: string): Omit<RepoRef, 'remoteName'> | undefined {
  const cleaned = url.trim().replace(/\.git$/, '');
  const scp = cleaned.match(/^(?:[^@/\s]+@)?([^:/\s]+):([^/].+)$/);
  if (scp) {
    return fromPath(scp[1], scp[2]);
  }
  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname;
    const path = parsed.pathname.replace(/^\/+/, '');
    return fromPath(host, path);
  } catch {
    return undefined;
  }
}

export function parseRepositoryOverride(value: string): Omit<RepoRef, 'remoteName'> | undefined {
  const parts = value.trim().replace(/\.git$/, '').split('/').filter(Boolean);
  if (parts.length < 3) {
    return undefined;
  }
  const repo = parts[parts.length - 1];
  const owner = parts[parts.length - 2];
  const host = parts.slice(0, -2).join('/');
  if (!host || host.includes(' ')) {
    return undefined;
  }
  return { host, owner, repo, fullRepo: `${host}/${owner}/${repo}` };
}

function fromPath(host: string, path: string): Omit<RepoRef, 'remoteName'> | undefined {
  const parts = path.split('/').filter(Boolean);
  if (!host || parts.length < 2) {
    return undefined;
  }
  const repo = parts[parts.length - 1];
  const owner = parts[parts.length - 2];
  return { host, owner, repo, fullRepo: `${host}/${owner}/${repo}` };
}

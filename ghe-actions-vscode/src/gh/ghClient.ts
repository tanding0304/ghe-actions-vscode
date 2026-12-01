import { execFile } from 'node:child_process';
import * as vscode from 'vscode';

export type GhErrorKind = 'not-found' | 'auth' | 'timeout' | 'command';

export class GhError extends Error {
  constructor(
    message: string,
    readonly kind: GhErrorKind,
    readonly stderr: string,
    readonly exitCode: number | undefined,
  ) {
    super(message);
    this.name = 'GhError';
  }
}

export interface GhResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  elapsedMs: number;
}

const GH_CANDIDATES = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'];
const WIN_CANDIDATES = ['C:\\Program Files\\GitHub CLI\\gh.exe'];

export class GhClient {
  private resolvedPath: string | undefined;
  private readonly inflight = new Map<string, Promise<GhResult>>();

  constructor(private readonly output: vscode.OutputChannel) {}

  invalidatePath(): void {
    this.resolvedPath = undefined;
  }

  async resolvePath(configured: string): Promise<string> {
    if (this.resolvedPath && !configured) {
      return this.resolvedPath;
    }
    const candidates = [
      configured,
      'gh',
      ...(process.platform === 'win32' ? WIN_CANDIDATES : GH_CANDIDATES),
    ].filter((item, index, all) => item && all.indexOf(item) === index);

    let last: unknown;
    for (const candidate of candidates) {
      try {
        await runFile(candidate, ['--version'], 10_000);
        this.resolvedPath = candidate;
        return candidate;
      } catch (error) {
        last = error;
      }
    }
    const detail = last instanceof Error ? last.message : 'gh --version failed';
    throw new GhError(`找不到 gh CLI。${detail}`, 'not-found', detail, undefined);
  }

  async exec(
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; configuredPath?: string },
  ): Promise<GhResult> {
    const gh = await this.resolvePath(options?.configuredPath ?? '');
    const key = `${gh}\0${options?.cwd ?? ''}\0${args.join('\0')}`;
    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }
    const pending = this.run(gh, args, options?.cwd, options?.timeoutMs ?? 60_000);
    this.inflight.set(key, pending);
    try {
      return await pending;
    } finally {
      this.inflight.delete(key);
    }
  }

  async execJson<T>(args: string[], options?: { cwd?: string; timeoutMs?: number; configuredPath?: string }): Promise<T> {
    const result = await this.exec(args, options);
    try {
      return JSON.parse(result.stdout) as T;
    } catch {
      throw new GhError('gh 返回的 JSON 无法解析', 'command', result.stderr || result.stdout.slice(0, 500), result.exitCode);
    }
  }

  private async run(gh: string, args: string[], cwd: string | undefined, timeoutMs: number): Promise<GhResult> {
    const started = Date.now();
    const shown = [gh, ...args].join(' ');
    try {
      const result = await runFile(gh, args, timeoutMs, cwd);
      const elapsedMs = Date.now() - started;
      this.output.appendLine(`$ ${shown}`);
      this.output.appendLine(`exit ${result.exitCode} in ${elapsedMs}ms`);
      if (result.stderr.trim()) {
        this.output.appendLine(result.stderr.trimEnd());
      }
      return { ...result, elapsedMs };
    } catch (error) {
      const elapsedMs = Date.now() - started;
      const ghError = asGhError(error);
      this.output.appendLine(`$ ${shown}`);
      this.output.appendLine(`exit ${ghError.exitCode ?? 'err'} in ${elapsedMs}ms`);
      if (ghError.stderr.trim()) {
        this.output.appendLine(ghError.stderr.trimEnd());
      } else {
        this.output.appendLine(ghError.message);
      }
      throw ghError;
    }
  }
}

function asGhError(error: unknown): GhError {
  if (error instanceof GhError) {
    return error;
  }
  const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
  const stderr = `${err.stderr ?? ''}${err.stdout ?? ''}`;
  if (err.code === 'ENOENT') {
    return new GhError('找不到 gh 可执行文件', 'not-found', stderr || err.message, undefined);
  }
  if (err.killed || /timed out/i.test(err.message)) {
    return new GhError('gh 执行超时', 'timeout', stderr || err.message, err.code ? undefined : 124);
  }
  const rawCode = (err as { code?: unknown }).code;
  const code = typeof rawCode === 'number' ? rawCode : undefined;
  const kind = /auth|login|token|scope/i.test(stderr) ? 'auth' : 'command';
  return new GhError(stderr.trim() || err.message || 'gh 执行失败', kind, stderr, code);
}

function runFile(file: string, args: string[], timeoutMs: number, cwd?: string): Promise<GhResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 20 * 1024 * 1024,
        windowsHide: true,
        env: process.env,
      },
      (error, stdout, stderr) => {
        if (error) {
          const wrapped = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
          wrapped.stdout = stdout;
          wrapped.stderr = stderr;
          reject(wrapped);
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr), exitCode: 0, elapsedMs: 0 });
      },
    );
  });
}

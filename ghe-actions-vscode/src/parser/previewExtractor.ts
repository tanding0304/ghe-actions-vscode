import { WorkflowJob } from '../gh/types';

const ANCHORS = ['部署预览', '基础设施变更预览', '操作预览', '---------- Terraform Plan ----------'];
const MAX_CHARS = 80_000;

export interface PreviewBlock {
  title: string;
  body: string;
  truncated: boolean;
  kind: 'terraform' | 'deploy' | 'operation' | 'text';
}

interface LogLine {
  step: string;
  message: string;
}

export function pickPreviewJob(jobs: WorkflowJob[]): WorkflowJob | undefined {
  const approveIndex = jobs.findIndex((job) => /approv/i.test(job.name));
  const candidates = jobs.filter((job, index) => {
    if (approveIndex >= 0 && index >= approveIndex) {
      return false;
    }
    return /plan|build|preview/i.test(job.name);
  });
  const completed = candidates.filter((job) => job.conclusion === 'success' || job.status === 'completed');
  const pool = completed.length > 0 ? completed : candidates;
  return pool[pool.length - 1];
}

export function extractPreview(log: string): PreviewBlock | null {
  const groups = groupSteps(parseLog(log));
  const matched = groups.filter((group) => ANCHORS.some((anchor) => group.body.includes(anchor)));
  const group = matched[matched.length - 1];
  if (!group) {
    return null;
  }
  const anchor = ANCHORS.find((item) => group.body.includes(item)) ?? '预览';
  const start = group.body.indexOf(anchor);
  let body = group.body.slice(start).replace(/^\s+/, '');
  const truncated = body.length > MAX_CHARS;
  if (truncated) {
    body = body.slice(0, MAX_CHARS);
  }
  return {
    title: group.step || anchor,
    body,
    truncated,
    kind: kindOf(body),
  };
}

export function reviewerLogins(reviewers: Array<{ reviewer?: { login?: string; name?: string } }> | undefined): string[] {
  const names = new Set<string>();
  for (const entry of reviewers ?? []) {
    const login = entry.reviewer?.login || entry.reviewer?.name;
    if (login) {
      names.add(login);
    }
  }
  return [...names];
}

function kindOf(body: string): PreviewBlock['kind'] {
  if (body.includes('Terraform Plan')) {
    return 'terraform';
  }
  if (body.includes('操作预览')) {
    return 'operation';
  }
  if (body.includes('部署预览')) {
    return 'deploy';
  }
  return 'text';
}

function parseLog(log: string): LogLine[] {
  return log.split(/\r?\n/).map((line) => {
    const parts = line.split('\t');
    if (parts.length >= 3) {
      return { step: parts[1], message: stripTimestamp(parts.slice(2).join('\t')) };
    }
    return { step: '', message: stripTimestamp(line) };
  });
}

function stripTimestamp(message: string): string {
  return message.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '');
}

function groupSteps(lines: LogLine[]): Array<{ step: string; body: string }> {
  const groups: Array<{ step: string; lines: string[] }> = [];
  for (const line of lines) {
    const current = groups[groups.length - 1];
    if (!current || current.step !== line.step) {
      groups.push({ step: line.step, lines: [line.message] });
    } else {
      current.lines.push(line.message);
    }
  }
  return groups.map((group) => ({ step: group.step, body: group.lines.join('\n') }));
}

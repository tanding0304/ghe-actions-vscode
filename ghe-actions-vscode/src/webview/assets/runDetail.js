const vscode = acquireVsCodeApi();

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colorize(text) {
  return esc(text).split('\n').map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('+') && !trimmed.startsWith('+++')) return `<span class="add">${line}</span>`;
    if (trimmed.startsWith('-') && !trimmed.startsWith('---')) return `<span class="del">${line}</span>`;
    if (trimmed.startsWith('~') || trimmed.startsWith('!')) return `<span class="mod">${line}</span>`;
    return line;
  }).join('\n');
}

let state = null;
let filterText = '';
const openSteps = new Set();
let seededFor = 0;

function statusMark(status, conclusion) {
  const value = conclusion || status || '';
  if (value === 'success' || value === 'completed') return '✓';
  if (value === 'failure') return '✗';
  if (value === 'cancelled' || value === 'skipped') return '–';
  if (value === 'in_progress' || value === 'queued' || value === 'waiting' || value === 'pending') return '●';
  return '○';
}

function statusClass(status, conclusion) {
  const value = conclusion || status || '';
  if (value === 'success') return 'ok';
  if (value === 'failure') return 'bad';
  if (value === 'in_progress' || value === 'queued' || value === 'waiting') return 'run';
  return 'muted';
}

function parseSteps(raw, job) {
  const groups = new Map();
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    const named = parts.length >= 3;
    const step = named ? parts[1] : 'log';
    const message = (named ? parts.slice(2).join('\t') : line).replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '');
    if (!groups.has(step)) groups.set(step, []);
    groups.get(step).push(message);
  }
  const declared = job && Array.isArray(job.steps) ? job.steps : [];
  const used = new Set();
  const steps = declared.map((step) => {
    used.add(step.name);
    return { name: step.name, status: step.status, conclusion: step.conclusion, lines: groups.get(step.name) || [] };
  });
  for (const [name, lines] of groups) {
    if (!used.has(name)) steps.push({ name, status: '', conclusion: '', lines });
  }
  return steps;
}

function selectedJob() {
  return (state.jobs || []).find((job) => job.databaseId === state.selectedJobId) || (state.jobs || [])[0];
}

function renderPreview(preview) {
  if (!preview) return '<p class="muted">没有找到 Deployment Preview / Terraform Plan 片段。</p>';
  const note = preview.truncated ? '<div class="banner">日志过长，已截断。</div>' : '';
  return `${note}<h2>${esc(preview.title)}</h2><pre class="log">${colorize(preview.body)}</pre>`;
}

function stepHtml(step) {
  const needle = filterText.trim().toLowerCase();
  const lines = needle ? step.lines.filter((line) => line.toLowerCase().includes(needle)) : step.lines;
  const open = openSteps.has(step.name);
  if (needle && lines.length === 0 && !step.name.toLowerCase().includes(needle)) return '';
  const body = open ? `<pre class="log">${colorize(lines.join('\n'))}</pre>` : '';
  return `<section class="gh-step ${open ? 'open' : ''}">
    <button type="button" class="step-head" data-step="${esc(step.name)}">
      <span class="mark ${statusClass(step.status, step.conclusion)}">${statusMark(step.status, step.conclusion)}</span>
      <span>${esc(step.name)}</span>
    </button>
    ${body}
  </section>`;
}

function render() {
  const root = document.getElementById('app');
  const run = state.run || {};
  const live = ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status);
  const canCancel = live;
  const jobs = (state.jobs || []).map((job) => {
    const active = job.databaseId === state.selectedJobId ? 'active' : '';
    return `<button type="button" class="job ${active}" data-job="${job.databaseId}">
      <span class="mark ${statusClass(job.status, job.conclusion)}">${statusMark(job.status, job.conclusion)}</span>
      <span>${esc(job.name)}</span>
    </button>`;
  }).join('');
  const job = selectedJob();
  const parsed = parseSteps(state.log, job);
  if (job && seededFor !== job.databaseId) {
    seededFor = job.databaseId;
    openSteps.clear();
    const interesting = parsed.filter((step) => step.conclusion === 'failure' || step.status === 'in_progress');
    for (const step of (interesting.length ? interesting : parsed.slice(-1))) openSteps.add(step.name);
  }
  const steps = parsed.map(stepHtml).join('');
  const pending = state.pending || [];
  let banner = '';
  if (run.status === 'waiting' || pending.length > 0) {
    const env = pending.map((item) => item.environment && item.environment.name).filter(Boolean).join(', ') || 'deploy-approval';
    const reviewers = (state.reviewers || []).join(', ') || '未知';
    const disabled = state.canApprove ? '' : 'disabled';
    banner = `<div class="banner"><strong>等待审批</strong> · ${esc(env)}
      ${state.canApprove ? '' : `<p class="muted">当前账号不能审批。Reviewers：${esc(reviewers)}</p>`}
      <label class="field"><span class="name">审批意见</span><textarea id="comment">${esc(state.comment || '')}</textarea></label>
      <div class="row"><button type="button" id="approve" ${disabled}>批准</button><button type="button" id="reject" class="danger" ${disabled}>拒绝</button></div>
    </div>${renderPreview(state.preview)}`;
  }
  const scroll = document.getElementById('steps')?.scrollTop || 0;
  root.innerHTML = `
    <header class="gh-head">
      <div>
        <h1><span class="mark ${statusClass(run.status, run.conclusion)}">${statusMark(run.status, run.conclusion)}</span> ${esc(run.displayTitle || ('Run ' + (run.databaseId || '')))}</h1>
        <p class="muted">${esc(run.headBranch || '')} · ${esc(run.workflowName || state.workflowName || '')} · ${esc(run.conclusion || run.status || '')}${live ? ' · 日志自动刷新' : ''}</p>
      </div>
      <div class="row">
        <details class="menu">
          <summary>Re-run jobs</summary>
          <button type="button" id="rerunFailed">Re-run failed jobs</button>
          <button type="button" id="rerun">Re-run all jobs</button>
        </details>
        ${canCancel ? '<button type="button" id="cancel" class="secondary">Cancel workflow</button>' : ''}
        <button type="button" id="web" class="secondary">View on GitHub</button>
      </div>
    </header>
    ${state.error ? `<div class="banner error">${esc(state.error)}</div>` : ''}
    ${banner}
    <div class="gh-body">
      <aside class="jobs">${jobs || '<p class="muted">无 Job</p>'}</aside>
      <section>
        <div class="row">
          <strong>${esc(job ? job.name : '')}</strong>
          <input class="grow" type="search" id="filter" placeholder="Search logs" value="${esc(filterText)}"/>
        </div>
        <div id="steps">${steps || '<p class="muted">这个 Job 还没有日志</p>'}</div>
      </section>
    </div>
  `;
  const pane = document.getElementById('steps');
  if (pane) pane.scrollTop = scroll;
}

window.addEventListener('message', (event) => {
  state = event.data;
  render();
});

document.body.addEventListener('click', (event) => {
  const step = event.target.closest('[data-step]');
  if (step) {
    const name = step.dataset.step;
    if (openSteps.has(name)) openSteps.delete(name);
    else openSteps.add(name);
    render();
    return;
  }
  const target = event.target.closest('button');
  if (!target) return;
  const comment = document.getElementById('comment')?.value || '';
  const map = { rerunFailed: 'rerunFailed', rerun: 'rerun', cancel: 'cancel', web: 'openWeb', approve: 'approve', reject: 'reject' };
  if (map[target.id]) {
    vscode.postMessage({ type: map[target.id], comment });
    const menu = target.closest('details');
    if (menu) menu.open = false;
  }
  if (target.dataset.job) vscode.postMessage({ type: 'selectJob', jobId: Number(target.dataset.job) });
});

document.body.addEventListener('input', (event) => {
  if (event.target.id === 'filter') {
    filterText = event.target.value;
    render();
    const input = document.getElementById('filter');
    if (input) {
      input.focus();
      const length = input.value.length;
      input.setSelectionRange(length, length);
    }
  }
});

vscode.postMessage({ type: 'ready' });

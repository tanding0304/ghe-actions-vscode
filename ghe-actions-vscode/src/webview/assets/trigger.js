const vscode = acquireVsCodeApi();

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function quoteArg(value) {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(value)) return value;
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

let state = null;
const filters = {};
let branchQuery = '';
let branchOpen = false;
let choiceOpen = '';
let choiceQuery = '';

function valuesFromDom() {
  const values = {};
  for (const input of state.inputs || []) {
    if (input.type === 'choice') {
      values[input.name] = state.values?.[input.name] ?? input.defaultValue ?? '';
      continue;
    }
    const node = document.querySelector(`[data-name="${CSS.escape(input.name)}"]`);
    if (!node) {
      values[input.name] = state.values?.[input.name] ?? input.defaultValue ?? '';
      continue;
    }
    values[input.name] = node.dataset.kind === 'boolean' ? (node.checked ? 'true' : 'false') : node.value;
  }
  return values;
}

function confirmWord(values) {
  const confirm = (state.inputs || []).find((input) => input.name === 'confirm');
  if (!confirm) return null;
  const quoted = (confirm.description.match(/"([^"]+)"/) || [])[1] || '';
  if (state.zone === 'danger') return quoted || 'destroy';
  if (values.command === 'delete') return quoted || 'delete';
  return null;
}

function commandText(ref, values) {
  const args = [state.ghPath || 'gh', 'workflow', 'run', state.fileName, '-R', state.fullRepo, '--ref', ref || ''];
  for (const input of state.inputs || []) {
    args.push('-f', `${input.name}=${values[input.name] ?? ''}`);
  }
  return args.map(quoteArg).join(' ');
}

function refreshChrome() {
  if (!state) return;
  const values = valuesFromDom();
  const word = confirmWord(values);
  const missing = (state.inputs || []).some((input) => input.required && input.type !== 'boolean' && !(values[input.name] || '').trim());
  const confirmOk = !word || values.confirm === word;
  const canSubmit = state.hasDispatch && !state.error && !missing && confirmOk && Boolean(state.ref);
  const dangerous = state.zone === 'danger' || values.environment === 'prod' || values.command === 'delete';
  const hint = document.getElementById('confirmHint');
  hint.className = word ? `banner ${confirmOk ? '' : 'error'}` : 'hidden';
  hint.textContent = word ? `需要在 confirm 中填写 “${word}” 才能触发。` : '';
  for (const id of ['run', 'watch']) {
    const button = document.getElementById(id);
    button.disabled = !canSubmit;
    button.className = dangerous ? 'danger' : '';
  }
  document.getElementById('command').textContent = commandText(state.ref, values);
  const bool = document.querySelector('[data-kind="boolean"]');
  if (bool) {
    const label = bool.parentElement;
    const text = label.querySelector('.bool-value');
    if (text) text.textContent = bool.checked ? 'true' : 'false';
  }
}

function fieldHtml(input, value) {
  const desc = input.description ? `<span class="desc">${esc(input.description)}</span>` : '';
  if (input.type === 'boolean') {
    return `<label class="field"><span class="name">${esc(input.name)}</span>${desc}
      <span class="check"><input type="checkbox" data-name="${esc(input.name)}" data-kind="boolean" ${value === 'true' ? 'checked' : ''}/> <span class="bool-value">${esc(value === 'true' ? 'true' : 'false')}</span></span>
    </label>`;
  }
  if (input.type === 'choice') {
    return `<label class="field"><span class="name">${esc(input.name)}</span>${desc}
      <button type="button" class="branch-button" data-choice-open="${esc(input.name)}">${esc(value || '选择')} ▾</button>
    </label>`;
  }
  return `<label class="field"><span class="name">${esc(input.name)}</span>${desc}
    <input type="text" data-name="${esc(input.name)}" value="${esc(value)}"/></label>`;
}

function historyText(entry) {
  const parts = (state.inputs || []).map((input) => {
    const value = entry.inputs?.[input.name];
    if (value == null || value === '') return '';
    return input.type === 'boolean' ? `${input.name}=${value}` : `${input.name}=${value}`;
  }).filter(Boolean);
  return parts.join('  ');
}

function branchListHtml() {
  const needle = branchQuery.trim().toLowerCase();
  const current = state.ref || '';
  let matches = (state.branches || []).filter((branch) => !needle || branch.toLowerCase().includes(needle));
  if (!needle && current) {
    matches = [current, ...matches.filter((branch) => branch !== current)];
  }
  if (matches.length === 0) {
    return '<p class="muted">没有匹配的分支</p>';
  }
  return `<div class="branch-list">${matches.map((branch) =>
    `<button type="button" class="${branch === current ? 'active' : ''}" data-branch="${esc(branch)}">${branch === current ? '✓ ' : ''}${esc(branch)}</button>`).join('')}</div>`;
}

function choiceListHtml() {
  const input = (state.inputs || []).find((item) => item.name === choiceOpen);
  if (!input) return '';
  const current = state.values?.[input.name] ?? input.defaultValue ?? '';
  const needle = choiceQuery.trim().toLowerCase();
  const matches = input.options.filter((option) => !needle || option.toLowerCase().includes(needle));
  if (matches.length === 0) return '<p class="muted">没有匹配的选项</p>';
  return `<div class="branch-list">${matches.map((option) =>
    `<button type="button" class="${option === current ? 'active' : ''}" data-option="${esc(option)}">${option === current ? '✓ ' : ''}${esc(option)}</button>`).join('')}</div>`;
}

function choiceModalHtml() {
  const input = (state.inputs || []).find((item) => item.name === choiceOpen);
  if (!input) return '';
  return `<div class="modal-back" id="choice-back"><div class="modal" role="dialog">
    <h2>${esc(input.description || input.name)}</h2>
    <input id="choice-find" type="search" placeholder="Find an option..." value="${esc(choiceQuery)}"/>
    ${choiceListHtml()}
  </div></div>`;
}

function render() {
  const root = document.getElementById('app');
  const zone = state.zone || 'global';
  const fields = (state.inputs || []).map((input) => fieldHtml(input, state.values?.[input.name] ?? input.defaultValue ?? '')).join('');
  const history = (state.history || []).map((entry, index) =>
    `<button type="button" class="history" data-history="${index}"><span>${esc(entry.ref)} · ${esc(entry.at)}</span><span class="muted">${esc(historyText(entry))}</span></button>`).join('');
  root.innerHTML = `
    <h1>${esc(state.name || '')}<span class="tag ${zone}">${esc(zone)}</span></h1>
    <p class="muted">${esc(state.fileName || '')} · ${esc(state.fullRepo || '')}</p>
    ${state.error ? `<div class="banner error">${esc(state.error)}</div>` : ''}
    ${history ? `<h2>上次参数</h2><div class="history-list">${history}</div>` : ''}
    ${state.requiresApproval ? '<p class="muted">此流程包含 deploy-approval 审批环境。</p>' : ''}
    <div class="form-grid">
      <label class="field"><span class="name">Use workflow from</span>
        <button type="button" id="branch-open" class="branch-button">${esc(state.ref || '选择分支')} ▾</button>
      </label>
      ${state.hasDispatch ? fields : '<div class="banner error">所选分支没有 workflow_dispatch，不能触发。</div>'}
    </div>
    ${branchOpen ? `<div class="modal-back" id="branch-back"><div class="modal" role="dialog">
      <h2>Switch branches</h2>
      <input id="branch-find" type="search" placeholder="Find a branch..." value="${esc(branchQuery)}"/>
      ${branchListHtml()}
    </div></div>` : ''}
    ${choiceOpen ? choiceModalHtml() : ''}
    <div id="confirmHint" class="hidden"></div>
    <div class="row">
      <button type="button" id="run">触发</button>
      <button type="button" id="watch">触发并 Watch 日志</button>
      <button type="button" id="copy" class="secondary">复制命令</button>
    </div>
    <h2>命令预览</h2>
    <pre id="command"></pre>
  `;
  refreshChrome();
  const find = document.getElementById('branch-find') || document.getElementById('choice-find');
  if (find && document.activeElement !== find) find.focus();
  document.querySelector('.branch-list .active')?.scrollIntoView({ block: 'nearest' });
}

window.addEventListener('message', (event) => {
  state = event.data;
  render();
});

document.body.addEventListener('change', (event) => {
  const target = event.target;
  if (target.id === 'branch-find') {
    return;
  }
  refreshChrome();
});

document.body.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'branch-find' || target.id === 'choice-find') {
    if (target.id === 'branch-find') branchQuery = target.value;
    else choiceQuery = target.value;
    const list = document.querySelector('.branch-list');
    const next = document.createElement('div');
    next.innerHTML = target.id === 'branch-find' ? branchListHtml() : choiceListHtml();
    const replacement = next.firstElementChild;
    if (list && replacement) list.replaceWith(replacement);
    else if (!list && replacement) target.insertAdjacentElement('afterend', replacement);
    return;
  }
  refreshChrome();
});

document.body.addEventListener('click', (event) => {
  if (event.target.id === 'branch-back' || event.target.id === 'choice-back') {
    branchOpen = false;
    branchQuery = '';
    choiceOpen = '';
    choiceQuery = '';
    render();
    return;
  }
  const target = event.target.closest('button');
  if (!target || !state) return;
  if (target.id === 'branch-open') {
    branchOpen = true;
    branchQuery = '';
    render();
    return;
  }
  if (target.dataset.choiceOpen) {
    state = { ...state, values: { ...state.values, ...valuesFromDom() } };
    branchOpen = false;
    choiceOpen = target.dataset.choiceOpen;
    choiceQuery = '';
    render();
    return;
  }
  if (target.dataset.option) {
    state = { ...state, values: { ...state.values, [choiceOpen]: target.dataset.option } };
    choiceOpen = '';
    choiceQuery = '';
    render();
    return;
  }
  if (target.dataset.branch) {
    state = { ...state, ref: target.dataset.branch };
    branchQuery = '';
    branchOpen = false;
    render();
    vscode.postMessage({ type: 'setRef', ref: target.dataset.branch });
    return;
  }
  if (target.id === 'refresh') vscode.postMessage({ type: 'refresh' });
  if (target.id === 'copy') vscode.postMessage({ type: 'copy', command: document.getElementById('command').textContent });
  if (target.id === 'run' || target.id === 'watch') {
    vscode.postMessage({
      type: 'submit',
      watch: target.id === 'watch',
      ref: state.ref,
      inputs: valuesFromDom(),
      command: document.getElementById('command').textContent,
    });
  }
  if (target.dataset.history != null) {
    const entry = state.history[Number(target.dataset.history)];
    if (!entry) return;
    state = { ...state, ref: entry.ref, values: { ...entry.inputs } };
    render();
    vscode.postMessage({ type: 'setRef', ref: entry.ref, inputs: entry.inputs });
  }
});

vscode.postMessage({ type: 'ready' });

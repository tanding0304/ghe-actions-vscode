import { parse } from 'yaml';
import {
  ParsedWorkflow,
  WorkflowInput,
  Zone,
  ZoneRules,
  defaultZoneRules,
} from '../gh/types';

export function fileNameOf(workflowPath: string): string {
  const parts = workflowPath.split('/');
  return parts[parts.length - 1] || workflowPath;
}

export function classifyZone(fileName: string, workflowName: string, rules: ZoneRules = defaultZoneRules): Zone {
  const file = fileName.toLowerCase();
  const keyword = rules.dangerKeyword.toLowerCase();
  if (
    (keyword && file.includes(keyword)) ||
    (keyword && workflowName.toLowerCase().includes(keyword))
  ) {
    return 'danger';
  }
  const prefix = rules.cnFilePrefix.toLowerCase();
  if (prefix && file.startsWith(prefix)) {
    return 'cn';
  }
  if (rules.cnNameToken && workflowName.includes(rules.cnNameToken)) {
    return 'cn';
  }
  return 'global';
}

export function parseWorkflowYaml(
  raw: string,
  workflowPath: string,
  rules: ZoneRules = defaultZoneRules,
): ParsedWorkflow {
  const doc = parse(raw, { version: '1.2' }) as Record<string, unknown> | null;
  const name = typeof doc?.name === 'string' ? doc.name : fileNameOf(workflowPath);
  const fileName = fileNameOf(workflowPath);
  const onNode = readOn(doc);
  const dispatch = onNode?.workflow_dispatch;
  const hasDispatch = dispatch !== undefined && dispatch !== null ? true : Object.prototype.hasOwnProperty.call(onNode ?? {}, 'workflow_dispatch');
  const inputsNode =
    dispatch && typeof dispatch === 'object'
      ? (dispatch as { inputs?: Record<string, unknown> }).inputs
      : undefined;
  return {
    name,
    fileName,
    zone: classifyZone(fileName, name, rules),
    hasDispatch: Boolean(hasDispatch && onNode && 'workflow_dispatch' in onNode),
    inputs: readInputs(inputsNode),
    requiresApproval: containsApprovalEnvironment(doc),
  };
}

export function requiredConfirmWord(workflow: ParsedWorkflow, inputs: Record<string, string>): string | null {
  const confirm = workflow.inputs.find((input) => input.name === 'confirm');
  if (!confirm) {
    return null;
  }
  const quoted = confirm.description.match(/"([^"]+)"/)?.[1] ?? '';
  if (workflow.zone === 'danger' || /destroy/i.test(workflow.fileName) || /destroy/i.test(workflow.name)) {
    return quoted || 'destroy';
  }
  if (inputs.command === 'delete') {
    return quoted || 'delete';
  }
  return null;
}

export function isDangerousTrigger(workflow: ParsedWorkflow, inputs: Record<string, string>): boolean {
  return workflow.zone === 'danger' || inputs.environment === 'prod' || inputs.command === 'delete';
}

export function quoteArg(value: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildRunCommand(options: {
  ghPath: string;
  fileName: string;
  fullRepo: string;
  ref: string;
  workflow: ParsedWorkflow;
  inputs: Record<string, string>;
}): string {
  const args = [
    options.ghPath || 'gh',
    'workflow',
    'run',
    options.fileName,
    '-R',
    options.fullRepo,
    '--ref',
    options.ref,
  ];
  for (const input of options.workflow.inputs) {
    const value = options.inputs[input.name] ?? '';
    args.push('-f', `${input.name}=${value}`);
  }
  return args.map(quoteArg).join(' ');
}

export function buildRunArgs(options: {
  fileName: string;
  fullRepo: string;
  ref: string;
  workflow: ParsedWorkflow;
  inputs: Record<string, string>;
}): string[] {
  const args = ['workflow', 'run', options.fileName, '-R', options.fullRepo, '--ref', options.ref];
  for (const input of options.workflow.inputs) {
    args.push('-f', `${input.name}=${options.inputs[input.name] ?? ''}`);
  }
  return args;
}

function readOn(doc: Record<string, unknown> | null): Record<string, unknown> | undefined {
  if (!doc) {
    return undefined;
  }
  const on = doc.on ?? doc.true;
  return on && typeof on === 'object' ? (on as Record<string, unknown>) : undefined;
}

function readInputs(inputs: Record<string, unknown> | undefined): WorkflowInput[] {
  if (!inputs) {
    return [];
  }
  return Object.entries(inputs).map(([name, raw]) => {
    const spec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const type = spec.type === 'boolean' || spec.type === 'choice' ? spec.type : 'string';
    const options = Array.isArray(spec.options) ? spec.options.map((item) => String(item)) : [];
    let defaultValue = '';
    if (typeof spec.default === 'boolean') {
      defaultValue = spec.default ? 'true' : 'false';
    } else if (spec.default !== undefined && spec.default !== null) {
      defaultValue = String(spec.default);
    } else if (type === 'boolean') {
      defaultValue = 'false';
    } else if (type === 'choice' && options[0]) {
      defaultValue = options[0];
    }
    return {
      name,
      description: typeof spec.description === 'string' ? spec.description : '',
      required: spec.required === true,
      type,
      options,
      defaultValue,
    };
  });
}

function containsApprovalEnvironment(doc: Record<string, unknown> | null): boolean {
  return JSON.stringify(doc ?? {}).includes('deploy-approval');
}

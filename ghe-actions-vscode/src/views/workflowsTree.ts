import * as vscode from 'vscode';
import { Zone } from '../gh/types';
import { GheSession, ListedWorkflow } from '../session';

type Node = ZoneNode | WorkflowNode | MessageNode;

class ZoneNode extends vscode.TreeItem {
  constructor(readonly zone: Zone, readonly count: number) {
    super(labelOf(zone), vscode.TreeItemCollapsibleState.Expanded);
    this.description = String(count);
    this.contextValue = 'zone';
    this.iconPath = new vscode.ThemeIcon(zone === 'danger' ? 'warning' : zone === 'cn' ? 'cloud' : 'globe');
  }
}

class WorkflowNode extends vscode.TreeItem {
  constructor(readonly workflow: ListedWorkflow) {
    super(workflow.name, vscode.TreeItemCollapsibleState.None);
    this.description = workflow.fileName;
    this.contextValue = 'workflow';
    this.tooltip = workflow.path;
    this.command = { command: 'gheActions.openTrigger', title: 'Open Trigger', arguments: [workflow] };
    this.iconPath = new vscode.ThemeIcon('play');
  }
}

class MessageNode extends vscode.TreeItem {
  constructor(label: string, command?: vscode.Command) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'message';
    this.command = command;
  }
}

const ORDER: Zone[] = ['global', 'cn', 'danger'];

export class WorkflowsTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly session: GheSession) {
    session.onDidChange(() => this.changed.fire(undefined));
  }

  getTreeItem(element: Node): vscode.TreeItem {
    return element;
  }

  getChildren(element?: Node): Node[] {
    if (!this.session.repo) {
      return [new MessageNode(this.session.setupError || '正在解析仓库…')];
    }
    if (!this.session.authOk) {
      return [new MessageNode(this.session.setupError || this.session.authMessage || '未登录 GHE', {
        command: 'gheActions.login',
        title: 'Sign in',
      })];
    }
    if (!element) {
      return ORDER
        .map((zone) => new ZoneNode(zone, this.session.workflows.filter((item) => item.zone === zone).length))
        .filter((zone) => zone.count > 0);
    }
    if (element instanceof ZoneNode) {
      return this.session.workflows
        .filter((item) => item.zone === element.zone)
        .map((item) => new WorkflowNode(item));
    }
    return [];
  }
}

function labelOf(zone: Zone): string {
  if (zone === 'cn') return 'CN (阿里云)';
  if (zone === 'danger') return 'Danger';
  return 'Global (AWS)';
}

export function workflowFromUnknown(value: unknown): ListedWorkflow | undefined {
  if (value instanceof WorkflowNode) {
    return value.workflow;
  }
  if (value && typeof value === 'object' && 'path' in value && 'fileName' in value) {
    return value as ListedWorkflow;
  }
  return undefined;
}

export type Zone = 'global' | 'cn' | 'danger';

export interface ZoneRules {
  cnFilePrefix: string;
  cnNameToken: string;
  dangerKeyword: string;
}

export const defaultZoneRules: ZoneRules = {
  cnFilePrefix: 'cn-',
  cnNameToken: 'CN',
  dangerKeyword: 'destroy',
};

export interface RepoRef {
  host: string;
  owner: string;
  repo: string;
  /** host/owner/repo, passed to gh -R */
  fullRepo: string;
  remoteName: string;
}

export interface WorkflowSummary {
  id: number;
  name: string;
  path: string;
  state: string;
}

export interface WorkflowInput {
  name: string;
  description: string;
  required: boolean;
  type: 'choice' | 'boolean' | 'string';
  options: string[];
  defaultValue: string;
}

export interface ParsedWorkflow {
  name: string;
  fileName: string;
  zone: Zone;
  hasDispatch: boolean;
  inputs: WorkflowInput[];
  requiresApproval: boolean;
}

export interface WorkflowRun {
  databaseId: number;
  displayTitle: string;
  workflowName: string;
  status: string;
  conclusion: string | null;
  headBranch: string;
  event: string;
  createdAt: string;
  url: string;
}

export interface WorkflowJob {
  databaseId: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  steps?: Array<{ name: string; status: string; conclusion: string | null; number: number }>;
}

export interface RunDetails {
  databaseId: number;
  status: string;
  conclusion: string | null;
  url: string;
  headBranch: string;
  displayTitle: string;
  jobs: WorkflowJob[];
}

export interface PendingDeployment {
  environment: { id: number; name: string };
  current_user_can_approve: boolean;
  reviewers?: Array<{ reviewer?: { login?: string; name?: string } }>;
}

export interface TriggerValues {
  ref: string;
  inputs: Record<string, string>;
}

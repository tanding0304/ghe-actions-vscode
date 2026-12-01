import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGitRemote } from '../src/gh/repoUrl';
import {
  buildRunArgs,
  classifyZone,
  isDangerousTrigger,
  parseWorkflowYaml,
  requiredConfirmWord,
} from '../src/parser/workflowParser';

function load(file: string, yaml: string) {
  return parseWorkflowYaml(yaml, `.github/workflows/${file}`);
}

const serviceYaml = `
name: Global Service Deploy
on:
  workflow_dispatch:
    inputs:
      environment:
        description: 部署环境
        required: true
        type: choice
        options: [dev, test, prod]
      service:
        description: 部署服务
        required: true
        type: choice
        options: [timer, game]
      update_league:
        description: 仅 game 可用
        required: true
        type: boolean
        default: false
jobs:
  approve:
    environment: deploy-approval
    runs-on: self-hosted
    steps: []
`;

const infraYaml = `
name: Global Infra Deploy
on:
  workflow_dispatch:
    inputs:
      service:
        type: choice
        options: [timer, game, gateway, logic, match, friend, chat, mail, rank, pay]
jobs:
  approve:
    environment: deploy-approval
`;

const destroyYaml = `
name: Event Checker Infra Destroy
on:
  workflow_dispatch:
    inputs:
      confirm:
        description: 输入 "destroy" 确认
        required: true
        type: string
`;

const queueYaml = `
name: CN MNS Queue Deploy
on:
  workflow_dispatch:
    inputs:
      command:
        type: choice
        options: [create, delete]
      confirm:
        description: 删除时输入 "delete"
        required: false
        type: string
jobs:
  approve:
    environment: deploy-approval
`;

test('classifies workflow files by name', () => {
  assert.equal(load('deploy-service.yml', serviceYaml).zone, 'global');
  assert.equal(load('cn-deploy-service.yml', serviceYaml.replace('Global', 'CN')).zone, 'cn');
  assert.equal(load('destroy-event-checker-infra.yml', destroyYaml).zone, 'danger');
  for (const file of ['deploy-service.yml', 'cn-deploy-service.yml', 'destroy-event-checker-infra.yml']) {
    const parsed = load(file, file.startsWith('destroy') ? destroyYaml : serviceYaml);
    assert.equal(parsed.hasDispatch, true, file);
    assert.ok(parsed.inputs.length > 0, file);
  }
});

test('parses choice, boolean, and confirm inputs', () => {
  const service = load('deploy-service.yml', serviceYaml);
  const league = service.inputs.find((input) => input.name === 'update_league');
  assert.equal(league?.type, 'boolean');
  assert.equal(league?.required, true);
  assert.equal(league?.defaultValue, 'false');
  assert.equal(league?.description, '仅 game 可用');
  assert.equal(service.requiresApproval, true);
  assert.ok(service.inputs.find((input) => input.name === 'service')!.options.includes('game'));

  const infra = load('deploy-infra.yml', infraYaml);
  assert.equal(infra.inputs.find((input) => input.name === 'service')!.options.length, 10);

  const destroy = load('destroy-event-checker-infra.yml', destroyYaml);
  assert.equal(destroy.inputs.find((input) => input.name === 'confirm')!.required, true);
  assert.equal(requiredConfirmWord(destroy, {}), 'destroy');

  const queue = load('cn-deploy-mns-queue.yml', queueYaml);
  assert.equal(requiredConfirmWord(queue, { command: 'create' }), null);
  assert.equal(requiredConfirmWord(queue, { command: 'delete' }), 'delete');
  assert.equal(queue.requiresApproval, true);
});

test('boolean flags are always explicit and prod is dangerous', () => {
  const service = load('deploy-service.yml', serviceYaml);
  const args = buildRunArgs({
    fileName: service.fileName,
    fullRepo: 'ghe.example/org/repo',
    ref: 'main',
    workflow: service,
    inputs: { environment: 'dev', service: 'game', update_league: 'false' },
  });
  assert.ok(args.includes('-f'));
  assert.ok(args.includes('update_league=false'));
  assert.equal(isDangerousTrigger(service, { environment: 'prod' }), true);
  assert.equal(isDangerousTrigger(service, { environment: 'dev' }), false);
  assert.equal(isDangerousTrigger(load('destroy-event-checker-infra.yml', destroyYaml), { environment: 'dev' }), true);
});

test('parses scp remotes that are not git@', () => {
  const parsed = parseGitRemote('user@ghe.example:org/repo.git');
  assert.equal(parsed?.host, 'ghe.example');
  assert.equal(parsed?.owner, 'org');
  assert.equal(parsed?.repo, 'repo');
  assert.equal(parsed?.fullRepo, 'ghe.example/org/repo');
  assert.equal(parseGitRemote('git@github.com:org/repo.git')?.fullRepo, 'github.com/org/repo');
});

test('danger wins over the cn prefix', () => {
  assert.equal(classifyZone('cn-destroy-stack.yml', 'CN Destroy'), 'danger');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkflowJob } from '../src/gh/types';
import { extractPreview, pickPreviewJob } from '../src/parser/previewExtractor';

function job(name: string, id: number, conclusion: string | null = 'success'): WorkflowJob {
  return { databaseId: id, name, status: 'completed', conclusion };
}

test('picks the completed preview job before approval', () => {
  const jobs = [
    job('Build & Preview', 1),
    job('Manual Approval', 2, null),
    job('Deploy', 3, null),
  ];
  jobs[1].status = 'waiting';
  assert.equal(pickPreviewJob(jobs)?.databaseId, 1);

  const plan = [
    job('Plan & Preview', 10),
    job('Approve', 11),
  ];
  assert.equal(pickPreviewJob(plan)?.name, 'Plan & Preview');
});

test('extracts a terraform preview step and strips timestamps', () => {
  const line = (step: string, message: string) =>
    `Plan & Preview\t${step}\t2024-01-01T00:00:00.0000000Z ${message}`;
  const log = [
    line('Terraform Plan', 'terraform plan noise'),
    line('Deployment Preview', '基础设施变更预览 — game (prod)'),
    line('Deployment Preview', '| 服务 | game |'),
    line('Deployment Preview', '---------- Terraform Plan ----------'),
    line('Deployment Preview', '  + aws_s3_bucket.logs'),
    line('Deployment Preview', '  ~ aws_iam_role.ci'),
    line('Deployment Preview', '  - aws_instance.old'),
    line('Upload Terraform Plan', 'uploaded'),
  ].join('\n');
  const preview = extractPreview(log);
  assert.ok(preview);
  assert.equal(preview!.kind, 'terraform');
  assert.equal(preview!.title, 'Deployment Preview');
  assert.match(preview!.body, /基础设施变更预览 — game \(prod\)/);
  assert.match(preview!.body, /\+ aws_s3_bucket\.logs/);
  assert.doesNotMatch(preview!.body, /uploaded/);
  assert.doesNotMatch(preview!.body, /2024-01-01/);
});

test('extracts a deployment preview and truncates huge logs', () => {
  const body = `部署预览 — game (test)\n${'x'.repeat(90_000)}`;
  const log = `Build\tDeployment Preview\t2024-01-01T00:00:00.0000000Z ${body.split('\n')[0]}\n` +
    `Build\tDeployment Preview\t2024-01-01T00:00:00.0000000Z ${'x'.repeat(90_000)}`;
  const preview = extractPreview(log);
  assert.equal(preview?.kind, 'deploy');
  assert.equal(preview?.truncated, true);
  assert.ok((preview?.body.length ?? 0) <= 80_000);
});

test('returns null when the log has no preview anchor', () => {
  assert.equal(extractPreview('Build\tCheckout\t2024-01-01T00:00:00.0000000Z done'), null);
});

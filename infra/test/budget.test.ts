import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('actual REST provider manages Cloudflare budget envelopes, drift and lifecycle without duplicate alerts', async t => {
  const root = resolve(import.meta.dirname, '..');
  const dir = await mkdtemp(join(tmpdir(), 'cloudflare-budget-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const policies = new Map<string, Record<string, unknown>>(), writes: Array<{ method: string; body: Record<string, unknown> }> = [];
  let next = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture-token');
    const path = `/accounts/${'a'.repeat(32)}/alerting/v3/policies`;
    assert.ok(req.url === path || req.url?.startsWith(path + '/'), 'only fixture budget endpoints are used');
    const id = req.url!.slice(path.length + 1);
    let result: unknown;
    if (req.method === 'GET') result = id ? policies.get(id) : [...policies.values()];
    else if (req.method === 'DELETE') { policies.delete(id); result = { id }; }
    else {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(body.alert_type, 'billing_budget_alert');
      assert.deepEqual(Object.keys(body.filters), ['total_spend_dollars']);
      writes.push({ method: req.method!, body });
      const key = req.method === 'POST' ? String(++next).padStart(32, '0') : id;
      policies.set(key, { ...body, id: key, created: '2026-11-13T00:00:00Z', modified: '2026-11-13T00:00:00Z', alert_interval: null });
      // Cloudflare returns only the ID from POST/PUT, not the full policy.
      result = { id: key };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, errors: [], messages: [], result }));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const port = (server.address() as { port: number }).port;
  const source = await readFile(join(root, 'main.tf'), 'utf8');
  await writeFile(join(dir, 'main.tf'), `terraform {
    required_providers { restful = { source = "magodo/restful", version = "0.25.2" } }
  }
  provider "restful" {
    base_url = "http://127.0.0.1:${port}"
    security = { http = { token = { token = var.api_token } } }
  }
  ${source.slice(source.indexOf('resource "restful_resource"'))}`);
  await copyFile(join(root, 'variables.tf'), join(dir, 'variables.tf'));
  await copyFile(join(root, '.terraform.lock.hcl'), join(dir, '.terraform.lock.hcl'));
  const env = { ...process.env, TF_IN_AUTOMATION: '1', TF_VAR_account_id: 'a'.repeat(32), TF_VAR_api_token: 'fixture-token', TF_VAR_budget_alert_emails: '["owner@example.com"]' };
  async function tf(args: string[], expected = 0) {
    const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
      const child = spawn('terraform', [`-chdir=${dir}`, args[0], '-no-color', ...args.slice(1)], { env });
      let output = '';
      child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
      child.on('error', reject); child.on('close', code => done({ code, output }));
    });
    assert.equal(result.code, expected, result.output);
    assert.ok(!result.output.includes('fixture-token'), 'credentials are not printed');
    return result.output;
  }
  await tf(['init', '-input=false', `-plugin-dir=${join(root, '.terraform/providers')}`]);
  await tf(['apply', '-auto-approve', '-input=false']);
  assert.equal(policies.size, 2);
  assert.deepEqual([...policies.values()].map(p => (p.filters as { total_spend_dollars: string[] }).total_spend_dollars[0]).sort(), ['1', '5']);
  await tf(['plan', '-input=false', '-detailed-exitcode']);
  assert.equal(writes.length, 2, 'refresh creates no duplicates');
  const first = [...policies.values()][0]; first.enabled = false;
  await tf(['plan', '-input=false', '-detailed-exitcode'], 2);
  await tf(['apply', '-auto-approve', '-input=false']);
  assert.ok([...policies.values()].every(p => p.enabled === true), 'out-of-band disabling is repaired');
  env.TF_VAR_budget_alert_emails = '["new-owner@example.com"]';
  await tf(['apply', '-auto-approve', '-input=false']);
  assert.equal(policies.size, 2, 'recipient changes update existing alerts');
  assert.ok([...policies.values()].every(p => JSON.stringify(p.mechanisms).includes('new-owner@example.com')));
  await tf(['plan', '-input=false', '-detailed-exitcode']);
  assert.ok(!(await readFile(join(dir, 'terraform.tfstate'), 'utf8')).includes('fixture-token'), 'ephemeral token stays out of state');
  await tf(['plan', '-input=false', '-out=credentials.tfplan']);
  const savedPlan = await tf(['show', '-json', 'credentials.tfplan']);
  assert.ok(!savedPlan.includes('fixture-token'), 'ephemeral token stays out of saved plans');
  await tf(['destroy', '-auto-approve', '-input=false']);
  assert.equal(policies.size, 0);
});

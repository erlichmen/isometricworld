import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terraformEnvironment, runInfra } from '../run.ts';

test('uses the project account and keeps API credentials in ephemeral provider environment only', () => {
  const base = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), TF_VAR_account_id: 'b'.repeat(32), TF_LOG: 'TRACE' };
  const explicit = terraformEnvironment({ ...base, CLOUDFLARE_API_TOKEN: 'secret' });
  assert.equal(explicit.TF_VAR_account_id, base.CLOUDFLARE_ACCOUNT_ID);
  assert.equal(explicit.TF_VAR_api_token, 'secret');
  assert.equal(explicit.TF_LOG, '');
  assert.equal(terraformEnvironment({ ...base, TF_VAR_api_token: ' token\n' }).TF_VAR_api_token, 'token');
  assert.throws(() => terraformEnvironment({}), /account_id/i);
  assert.throws(() => terraformEnvironment(base), /CLOUDFLARE_API_TOKEN/);
  assert.throws(() => runInfra(['destroy']), /Usage/);
});

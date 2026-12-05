import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCodexSeat, parseSeatLimits } from '../server/codex-seat.ts';
import { codex } from '../../pipeline/src/paint-codex.ts';
import { parseCodexUsage } from '../../shared/src/codex-usage.ts';

test('usage distinguishes cached input from output and rejects invalid counters', () => {
  assert.deepEqual(parseCodexUsage({ inputTokens: 100, cachedInputTokens: 80, outputTokens: 5 }), { inputTokens: 100, cachedInputTokens: 80, outputTokens: 5 });
  for (const input of [null, {}, { inputTokens: -1, cachedInputTokens: 0, outputTokens: 1 }, { inputTokens: 1, cachedInputTokens: 2, outputTokens: 1 }, { inputTokens: 1, cachedInputTokens: 0, outputTokens: Infinity }]) assert.equal(parseCodexUsage(input), undefined);
});

test('seat limits whitelist percentages and reset windows without credentials or fixed token quotas', () => {
  assert.deepEqual(parseSeatLimits({ rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 61, windowDurationMins: 10080, resetsAt: 1794985429, secret: 'private' }, secondary: null, accessToken: 'private' } } }), [{ name: 'codex', windows: [{ usedPercent: 61, windowDurationMins: 10080, resetsAt: 1794985429 }] }]);
  assert.deepEqual(parseSeatLimits({ rateLimits: { primary: { usedPercent: NaN } } }), []);
});

test('Codex JSON mode preserves diagnostics and reports turn input/output usage without generating images', async t => {
  const root = await mkdtemp(join(tmpdir(), 'codex-usage-')); t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'codex.mjs');
  await writeFile(executable, `#!/usr/bin/env node
if (!process.argv.includes('--json')) process.exit(1);
process.stdin.resume();
process.stdin.on('end', () => {
  process.stderr.write('fixture diagnostic\\n');
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:80,output_tokens:5}}));
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:50,cached_input_tokens:20,output_tokens:10}}));
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'fixture complete'}}));
});
`, { mode: 0o755 });
  for (const file of ['input.png', 'height.png', 'style.png', 'trees.png']) await writeFile(join(root, file), 'fixture');
  const previous = process.env.CODEX_PATH; process.env.CODEX_PATH = executable;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_PATH; else process.env.CODEX_PATH = previous; });
  const output = await codex(root, 'Fixture only');
  assert.match(output, /fixture complete/); assert.match(output, /fixture diagnostic/);
  assert.match(await readFile(join(root, 'codex.log'), 'utf8'), /"output_tokens":10/);
});

test('seat reader uses only initialize and account read, and handles missing Codex gracefully', async t => {
  const root = await mkdtemp(join(tmpdir(), 'codex-seat-')); t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'codex.mjs');
  await writeFile(executable, `#!/usr/bin/env node
import {createInterface} from 'node:readline';
createInterface({input:process.stdin}).on('line', line => {
  const msg=JSON.parse(line);
  if(msg.method==='initialize') console.log(JSON.stringify({id:0,result:{}}));
  else if(msg.method==='account/rateLimits/read') console.log(JSON.stringify({id:1,result:{rateLimits:{limitId:'codex',primary:{usedPercent:10,windowDurationMins:300,resetsAt:1794985429}},secret:'private'}}));
  else if(msg.method!=='initialized') process.exit(1);
});
`, { mode: 0o755 });
  const status = await readCodexSeat(executable);
  assert.equal(status.limits[0].windows[0].usedPercent, 10);
  assert.doesNotMatch(JSON.stringify(status), /private|secret/);
  assert.deepEqual((await readCodexSeat(join(root, 'missing'))).limits, []);
});

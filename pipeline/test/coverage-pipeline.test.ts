import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);

test('real fetch upgrades legacy bounds, reuses sufficient caches and records coverage only after success', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ghost-pipeline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = fileURLToPath(new URL('../../', import.meta.url));
  for (const path of ['pipeline/src', 'shared/src', 'data/raw/rothschild']) await mkdir(join(root, path), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  await symlink(join(repository, 'node_modules'), join(root, 'node_modules'));
  for (const file of ['fetch', 'scene', 'render', 'paths', 'areas', 'camera', 'places', 'osm-fetch', 'map-items'])
    await copyFile(join(repository, `pipeline/src/${file}.ts`), join(root, `pipeline/src/${file}.ts`));
  for (const file of ['index.ts', 'validate.ts', 'world.json'])
    await copyFile(join(repository, 'shared/src', file), join(root, 'shared/src', file));
  const raw = join(root, 'data/raw/rothschild');
  await writeFile(join(raw, 'osm.json'), JSON.stringify({ elements: [{ type: 'node', id: 99 }] }));
  await writeFile(join(root, 'mock.mjs'), `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, init) => {
  appendFileSync('requests.log', JSON.stringify({url: String(url), body: String(init?.body ?? '')}) + '\\n');
  if (process.env.FAIL_DOWNLOAD && String(url).includes('copernicus')) return new Response('Unavailable', {status: 503});
  return String(url).includes('arcgis') ? Response.json({features: []})
    : String(url).includes('copernicus') ? new Response('mock DEM bytes') : Response.json({elements: []});
};
`);
  const execute = (stage: string, fail = false) => run(process.execPath, ['--import', 'tsx', '--import', './mock.mjs', `pipeline/src/${stage}.ts`, 'rothschild'], {
    cwd: root, env: { ...process.env, FAIL_DOWNLOAD: fail ? '1' : '' }, timeout: 10000,
  });
  await assert.rejects(execute('scene'), /npm run fetch/, 'legacy raw data cannot produce a scene with ghost coverage');
  await assert.rejects(execute('render'), /npm run ground/, 'legacy ground cannot produce a render with ghost coverage');
  await execute('fetch');
  const coverageFile = join(raw, 'coverage.json');
  const coverage = JSON.parse(await readFile(coverageFile, 'utf8'));
  const world = JSON.parse(await readFile(join(root, 'shared/src/world.json'), 'utf8'));
  const selected = world.areas.rothschild.bbox;
  assert.ok(coverage.bbox[0] < selected[0] && coverage.bbox[1] < selected[1] && coverage.bbox[2] > selected[2] && coverage.bbox[3] > selected[3]);
  assert.deepEqual(JSON.parse(await readFile(join(raw, 'osm.json'), 'utf8')), { elements: [] }, 'legacy complete files must be refreshed');
  const requests = await readFile(join(root, 'requests.log'), 'utf8');
  assert.deepEqual(JSON.parse(await readFile(join(raw, 'items.json'), 'utf8')).elements, []);
  assert.ok(requests.includes('public_transport'), 'new POIs have their own cached source download');
  const municipal = JSON.parse(requests.split('\n')[0]);
  const envelope = new URL(municipal.url).searchParams.get('geometry')!.split(',').map(Number);
  assert.ok(envelope[0] < selected[1] && envelope[1] < selected[0], 'municipal data must include the ghost');
  await execute('fetch');
  assert.equal(await readFile(join(root, 'requests.log'), 'utf8'), requests, 'sufficient cached sources need no downloads');
  await execute('scene');
  assert.deepEqual(JSON.parse(await readFile(join(root, 'data/derived/rothschild/scene/coverage.json'), 'utf8')), coverage);
  await writeFile(coverageFile, '{"legacy":true}');
  const dem = join(root, 'data/raw/dem');
  await rm(join(dem, (await readdir(dem))[0]));
  await assert.rejects(execute('fetch', true), /DEM/);
  assert.equal(await readFile(coverageFile, 'utf8'), '{"legacy":true}', 'failed downloads must not certify new bounds');
});

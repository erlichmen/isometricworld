import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadOsmData } from '../src/osm-data.ts';

test('inspection and builds reuse complete OSM datasets and resume missing files from the same patches', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-osm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const generation = { outline: [], polygon: [], bbox: [1, 1, 1.001, 1.001] as [number, number, number, number] };
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json({ version: 0.6, osm3s: {}, elements: [{ type: 'node', id: 1, lat: 1, lon: 1, tags: { natural: 'tree' } }] });
  });
  const first = await loadOsmData(dir, generation), initial = requests;
  assert.ok(initial >= 4, 'all pipeline OSM datasets are loaded');
  const stamp = (await stat(join(dir, 'osm.json'))).mtimeMs;
  assert.deepEqual(await loadOsmData(dir, generation), first);
  assert.equal(requests, initial, 'completed downloads are not fetched again');
  assert.equal((await stat(join(dir, 'osm.json'))).mtimeMs, stamp, 'reuse does not invalidate rendered previews');
  await unlink(join(dir, 'roads.json'));
  assert.deepEqual(await loadOsmData(dir, generation), first);
  assert.equal(requests, initial, 'a missing dataset is assembled from cached Overpass parts');
  await writeFile(join(dir, 'items.json'), '{broken');
  assert.deepEqual(await loadOsmData(dir, generation), first);
  assert.equal(requests, initial, 'invalid complete files recover from valid cached parts');
  await unlink(join(dir, 'osm-coverage.json'));
  await writeFile(join(dir, 'coverage.json'), JSON.stringify(generation));
  assert.deepEqual(await loadOsmData(dir, generation), first);
  assert.equal(requests, initial, 'existing pipeline downloads migrate without refetching');
  await loadOsmData(dir, generation, true);
  assert.ok(requests > initial, 'the existing CLI force-refresh behavior remains available');
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'osm-coverage.json'), 'utf8')), generation);
  const beforeMove = requests;
  await loadOsmData(dir, { ...generation, bbox: [2, 2, 2.001, 2.001] });
  assert.ok(requests > beforeMove, 'changed coverage cannot reuse complete datasets from old bounds');
});

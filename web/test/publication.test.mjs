import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { loadPublication, loadRegionMetadata, publicationDirectory } from '../src/server/publication.mjs';

function fixture(t, cities = {}, defaultCity = '') {
  const directory = mkdtempSync(join(tmpdir(), 'publication-web-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const world = { regions: { alpha: { title: 'Published Alpha' }, beta: { title: 'Published Beta' }, unpublished: { title: 'Hidden' } }, cities, areas: {}, defaultCity };
  writeFileSync(join(directory, 'world.json'), JSON.stringify(world));
  for (const region of ['alpha', 'beta']) {
    mkdirSync(join(directory, 'regions', region, 'data'), { recursive: true });
    writeFileSync(join(directory, 'regions', region, 'data/world.json'), JSON.stringify({ mapOnly: true, files: { 'tiles-map': 'tiles-map.hash.json' } }));
  }
  return directory;
}

test('region-only home and routes use only published snapshot regions', t => {
  const publication = loadPublication(fixture(t));
  assert.deepEqual(publication.views.map(v => v.slug), ['alpha', 'beta']);
  assert.equal(publication.home.title, 'Published Alpha');
});
test('city view wins a same-region alias and default city opens first', t => {
  const city = { title: 'Alpha City', region: 'alpha', center: [10, 20], widthM: 3000 };
  const publication = loadPublication(fixture(t, { alpha: city }, 'alpha'));
  assert.equal(publication.views.length, 2);
  assert.deepEqual(publication.home.city, city);
});
test('cross-region route collisions fail before building', t => {
  assert.throws(() => loadPublication(fixture(t, { alpha: { title: 'Other city', region: 'beta' } })), /collision: alpha/);
});
test('static metadata is local without any network', async t => {
  const publication = loadPublication(fixture(t));
  const previous = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Unexpected network'); };
  t.after(() => { globalThis.fetch = previous; });
  assert.equal((await loadRegionMetadata(publication, 'alpha')).mapOnly, true);
  assert.deepEqual(await loadRegionMetadata(publication, 'missing'), {});
});
test('directory selection rejects relative candidates and unsafe archive ids', t => {
  assert.throws(() => publicationDirectory({ STATIC_PUBLICATION_DIR: './candidate' }), /absolute/);
  const directory = fixture(t);
  mkdirSync(join(directory, 'data/publications'), { recursive: true });
  writeFileSync(join(directory, 'data/publications/current.json'), JSON.stringify({ id: '../escape' }));
  assert.throws(() => publicationDirectory({}, directory), /Invalid/);
  assert.equal(publicationDirectory({ TILES_ORIGIN: 'https://example.invalid' }, directory), undefined);
});

test('shared Worker build ignores explicit and current local publications', async t => {
  const directory = fixture(t);
  assert.equal(publicationDirectory({ SHARED_WORKER_BUILD: '1', STATIC_PUBLICATION_DIR: directory }, directory), undefined);
  const prior = process.env.SHARED_WORKER_BUILD;
  process.env.SHARED_WORKER_BUILD = '1';
  t.after(() => { if (prior === undefined) delete process.env.SHARED_WORKER_BUILD; else process.env.SHARED_WORKER_BUILD = prior; });
  assert.deepEqual(await loadRegionMetadata(loadPublication(directory), 'alpha'), {});
});
test('R2 archives retain versioned map origins without changing root route slugs', t => {
  const directory = fixture(t), id = '00000000-0000-4000-8000-000000000001';
  writeFileSync(join(directory, 'publication.json'), JSON.stringify({ format: 'r2-region-v1', id }));
  const publication = loadPublication(directory);
  assert.equal(publication.releaseBase, `/releases/${id}`);
  assert.deepEqual(publication.views.map(view => view.slug), ['alpha', 'beta']);
});

test('relocated prerender loader uses the injected repository root for shared builds', async t => {
  const directory = fixture(t), bundled = join(directory, 'dist/.prerender/chunks/publication.mjs');
  mkdirSync(join(directory, 'shared/src'), { recursive: true });
  writeFileSync(join(directory, 'shared/src/world.json'), readFileSync(join(directory, 'world.json')));
  const previous = process.env.SHARED_WORKER_BUILD;
  process.env.SHARED_WORKER_BUILD = '1';
  t.after(() => { if (previous === undefined) delete process.env.SHARED_WORKER_BUILD; else process.env.SHARED_WORKER_BUILD = previous; });
  await build({ entryPoints: [fileURLToPath(new URL('../src/server/publication.mjs', import.meta.url))], outfile: bundled, bundle: true, platform: 'node', format: 'esm', define: { 'import.meta.env.PUBLICATION_PROJECT_ROOT': JSON.stringify(directory) } });
  const loader = await import(pathToFileURL(bundled).href);
  const publication = loader.loadPublication();
  assert.equal(publication.directory, undefined);
  assert.equal(publication.home.title, 'Published Alpha');
  assert.deepEqual(publication.views.map(view => view.slug), ['alpha', 'beta', 'unpublished']);
});

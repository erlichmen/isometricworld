import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('mutable metadata detaches inherited immutable caching', () => {
  const rules = readFileSync(join(root, 'web/public/_headers'), 'utf8').replace(/^#.*$/gm, '').trim().split(/\n(?=\/)/);
  const cache = path => {
    let values = [];
    for (const rule of rules) {
      const [pattern, ...headers] = rule.split('\n');
      if (!new RegExp('^' + pattern.replace(/[.]/g, '\\.').replaceAll('*', '.*') + '$').test(path)) continue;
      for (const header of headers.map(line => line.trim())) {
        if (header === '! Cache-Control') values = [];
        if (header.startsWith('Cache-Control:')) values.push(header.slice(14).trim());
      }
    }
    return values.join(', ');
  };
  assert.equal(cache('/regions/alpha/data/world.json'), 'public, max-age=60, stale-while-revalidate=600');
  for (const asset of ['/regions/alpha/tiles/map/0/0/0.avif', '/regions/alpha/tiles/map/0/0/0.png', '/regions/alpha/data/tiles-map.hash.json', '/_astro/map.hash.js']) {
    assert.equal(cache(asset), 'public, max-age=31536000, immutable');
  }
});

test('region opening fits exported bounds despite much larger municipal borders', () => {
  const source = readFileSync(join(root, 'web/src/scripts/map.ts'), 'utf8');
  const start = source.indexOf('viewer.addOnceHandler("open",');
  const end = source.indexOf('const credits =', start);
  let fitted;
  class Rect {
    constructor(x, y, width, height) { Object.assign(this, { x, y, width, height }); }
  }
  const viewport = {
    getContainerSize: () => ({ x: 1000, y: 800 }),
    fitBounds: rect => { fitted = rect; },
  };
  const viewer = { viewport, addOnceHandler: (_event, callback) => callback(), addHandler: () => {} };
  const context = { viewer, base: () => ({ addOnceHandler: () => {} }), world: { bounds: [[10, 20], [110, 220]] },
    borders: [{ rings: [[[-1000, -1000], [1000, 1000]]] }],
    globalToViewport: (x, y) => ({ x, y }), OpenSeadragon: { Rect },
    location: { hash: '', search: '' }, URLSearchParams, city: null,
  };
  runInNewContext(stripTypeScriptTypes(source.slice(start, end)), context);
  assert.deepEqual({ ...fitted }, { x: 20, y: 10, width: 200, height: 100 });
  context.location.hash = '#metro';
  runInNewContext(stripTypeScriptTypes(source.slice(start, end)), context);
  assert.deepEqual({ ...fitted }, { x: -1000, y: -1000, width: 2000, height: 2000 });
});

test('credential-free static build never advertises localhost canonical or social images', t => {
  const directory = mkdtempSync(join(tmpdir(), 'public-viewer-build-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const world = JSON.parse(readFileSync(join(root, 'shared/src/world.json'), 'utf8'));
  const region = Object.values(world.regions)[0];
  writeFileSync(join(directory, 'world.json'), JSON.stringify({ regions: { fixture: region }, cities: {}, areas: {}, defaultCity: '' }));
  const data = join(directory, 'regions/fixture/data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'world.json'), JSON.stringify({ files: { 'tiles-map': 'tiles-map.hash.json' }, previews: {
    fixture: { land: { file: 'preview/fixture.png', lqip: '' }, port: { file: 'preview/fixture.png', lqip: '' } },
  } }));
  const out = join(directory, 'site');
  execFileSync(process.execPath, [join(root, 'node_modules/astro/bin/astro.mjs'), 'build', '--outDir', out], {
    cwd: join(root, 'web'), env: { ...process.env, STATIC_PUBLICATION_DIR: directory, SITE_DOMAIN: '', TILES_ORIGIN: '', CLOUDFLARE_ACCOUNT_ID: '' }, stdio: 'pipe',
  });
  for (const path of ['index.html', 'fixture/index.html']) {
    const html = readFileSync(join(out, path), 'utf8');
    assert.doesNotMatch(html, /localhost|rel="canonical"|property="og:url"|property="og:image"|name="twitter:image"/);
    assert.match(html, /\/regions\/fixture\/preview\/fixture.png/);
    assert.match(html, /type="image\/png"/);
    assert.match(html, /data-view="null"/);
  }
});


test('PNG publications select the map pyramid without AVIF support', () => {
  const source = readFileSync(join(root, 'web/src/scripts/map.ts'), 'utf8');
  const start = source.indexOf('const files = world.files');
  const end = source.indexOf('const legacy =', start);
  const world = { format: 'png', files: { 'tiles-map': 'tiles-map.hash.json' } };
  const selected = runInNewContext(stripTypeScriptTypes(source.slice(start, end)) + '\n({modern, EXT, hasPhoto})', { world, avif: false });
  assert.deepEqual({ ...selected }, { modern: true, EXT: 'png', hasPhoto: false });
});

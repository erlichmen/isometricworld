import { optimizePng } from '../src/png.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, readdir, writeFile, rm, truncate, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { World } from '../../shared/src/index.ts';
import { buildCamera, BuildManager, readBuildWorld, type BuildInput, type BuildJob } from '../../editor/server/builds.ts';
import { renderIdentity } from '../../editor/server/mixed-preview.ts';
import { paintStyleIdentity } from '../src/paint-style.ts';
import { createPublicationService } from '../src/publication.ts';

const image = (color: string, size = 1024) => sharp({ create: { width: size, height: size, channels: 3, background: color } }).png();
async function fixture(t: { after(fn: () => unknown): void }, tiles = [{ x: 0, y: 0 }]) {
  const root = await mkdtemp(join(tmpdir(), 'publication-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const region = { title: 'Alpha', origin: { lat: 0, lon: 0, h: 0 }, headingDeg: 30, country: 'Test', municipalities: [], credits: ['© OpenStreetMap contributors', 'Copernicus DEM © DLR, Airbus', 'Painted with AI'] };
  const world: World = { regions: { alpha: region, beta: { ...region, title: 'Beta' } }, cities: { beta: { title: 'Beta', region: 'beta', center: [0, 0], widthM: 1024 } }, areas: { patch: { title: 'Patch', region: 'alpha', bbox: [0, 0, 0.001, 0.001] }, missing: { title: 'Missing', region: 'alpha', bbox: [0, 0, 0.001, 0.001] } }, defaultCity: 'beta' };
  await mkdir(join(root, 'shared/src'), { recursive: true });
  await writeFile(join(root, 'shared/src/world.json'), JSON.stringify(world));
  const base = join(root, 'data/derived/patch');
  for (const name of ['render', 'height']) await mkdir(join(base, name), { recursive: true });
  const manifest = { area: 'patch', bbox: world.areas.patch.bbox, camera: buildCamera(world, 'alpha'), tiles, attributions: world.regions.alpha.credits, generation: { outline: [[-10000, -10000], [10000, -10000], [10000, 10000], [-10000, 10000]] } };
  await writeFile(join(base, 'manifest.json'), JSON.stringify(manifest));
  for (const tile of tiles) {
    await image('#ff0000').toFile(join(base, 'render', `${tile.x}_${tile.y}.png`));
    await image('#000000', 256).toFile(join(base, 'height', `${tile.x}_${tile.y}.png`));
  }
  let failDeploy = false, deploys = 0, oversized = false, excessive = false;
  const objects = new Map<string, Uint8Array>();
  const service = createPublicationService({ origin: 'https://fixture.workers.dev', transport: {
    async get(key) { return objects.get(key) ?? null; },
    async put(key, bytes) { deploys++; if (failDeploy) throw new Error('mock upload failure'); objects.set(key, bytes); },
  }, run: async (command, args, options) => {
    if (command === 'npm') {
      await mkdir(join(root, 'web/dist'), { recursive: true });
      assert.equal(options.env.STATIC_PUBLICATION_DIR?.startsWith(root), true);
      assert.equal(options.env.SHARED_WORKER_BUILD, '');
      assert.match(options.env.PUBLICATION_RELEASE_ID!, /^[a-f0-9-]+$/);
      await writeFile(join(root, 'web/dist/index.html'), '<html>fixture public viewer</html>');
      await writeFile(join(root, 'web/dist/_headers'), 'not uploaded');
      await writeFile(join(root, 'web/dist/_redirects'), 'not uploaded');
      if (excessive) {
        await mkdir(join(root, 'web/dist/_astro'), { recursive: true });
        for (let group = 0; group < 20000; group += 200) await Promise.all(Array.from({ length: 200 }, (_, offset) => writeFile(join(root, 'web/dist', `_astro/asset-${group + offset}.js`), '')));
      }
      if (oversized) { await mkdir(join(root, 'web/dist/_astro'), { recursive: true }); const file = join(root, 'web/dist/_astro/oversized.js'); await writeFile(file, ''); await truncate(file, 25 * 1024 * 1024 + 1); }
      return '';
    }
    throw new Error('Unexpected command: ' + command);
  } });
  return { root, world, base, manifest, service, objects, fail: () => { failDeploy = true; }, oversized: () => { oversized = true; }, deploys: () => deploys, excessive: () => { excessive = true; } };
}

test('prepares independent map-only R2 candidates, excludes unbuilt areas and preserves per-region success on failure', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Publication must not access R2'); });
  const f = await fixture(t), { service, root } = f;
  f.world.cities.outside = { title: 'Outside', region: 'alpha', center: [1, 1], widthM: 1000 };
  await writeFile(join(root, 'shared/src/world.json'), JSON.stringify(f.world));
  const prepared = await service.preparePublication(root, 'alpha');
  assert.deepEqual(prepared.areas, ['patch']); assert.deepEqual(prepared.excluded, ['missing']);
  assert.deepEqual(prepared.coverage, { painted: 0, draft: 0, raw: 1 });
  const world = JSON.parse(await readFile(join(prepared.directory, 'world.json'), 'utf8'));
  assert.deepEqual(Object.keys(world.regions), ['alpha']); assert.deepEqual(world.cities, {});
  const data = JSON.parse(await readFile(join(prepared.directory, 'regions/alpha/data/world.json'), 'utf8'));
  assert.equal(data.format, 'png'); assert.equal(data.mapOnly, true); assert.equal(data.files['tiles-photo'], undefined);
  const index = JSON.parse(await readFile(join(prepared.directory, 'regions/alpha/data', data.files['tiles-map']), 'utf8'));
  assert.deepEqual(Object.keys(index), ['2', '3', '4', '5', '6', '7', '8']);
  for (const [zoom, tiles] of Object.entries(index)) for (const key of Object.keys(tiles as object)) {
    const [x, y] = key.split('_'); assert.ok((await readFile(join(prepared.directory, `regions/alpha/tiles/map/${zoom}/${x}/${y}.png`))).length);
  }
  assert.deepEqual(await readdir(join(prepared.directory, 'regions/alpha/tiles')), ['map']);
  const logs: string[] = [];
  const deployed = await service.deployPublication(root, prepared.id, line => logs.push(line)); assert.match(deployed.url!, /^https:\/\//); assert.ok(deployed.url!.endsWith('/alpha'));
  assert.equal(logs.at(-1), `Published ${deployed.url}`);
  // Prepare and deploy beta through the same real candidate path before replacing alpha.
  f.world.areas['beta-patch'] = { ...f.world.areas.patch, region: 'beta' };
  await writeFile(join(root, 'shared/src/world.json'), JSON.stringify(f.world));
  await cp(f.base, join(root, 'data/derived/beta-patch'), { recursive: true });
  await writeFile(join(root, 'data/derived/beta-patch/manifest.json'), JSON.stringify({ ...f.manifest, area: 'beta-patch', camera: buildCamera(f.world, 'beta') }));
  const beta = await service.preparePublication(root, 'beta');
  await service.deployPublication(root, beta.id);
  const currentPath = join(root, 'data/publications/regions/beta/current.json'), before = await readFile(currentPath, 'utf8');
  const next = await service.preparePublication(root, 'alpha');
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(next.directory, 'world.json'), 'utf8')).regions), ['alpha']);
  await assert.rejects(readFile(join(next.directory, 'regions/beta/data/world.json')), /ENOENT/);
  const alphaPointer = f.objects.get('regions/alpha/current.json');
  logs.length = 0;
  f.fail(); await assert.rejects(service.deployPublication(root, next.id, line => logs.push(line)), /mock upload failure/);
  assert.ok(logs.every(line => !line.startsWith('Published ')));
  assert.equal(await readFile(currentPath, 'utf8'), before);
  assert.deepEqual(f.objects.get('regions/alpha/current.json'), alphaPointer);
  await assert.rejects(service.readPublication(root, '../escape'), /Invalid publication/);
  assert.equal((await service.readPublication(root, beta.id)).url, 'https://fixture.workers.dev/beta');

});

test('publication mixing reuses compatible detailed/draft snapshots, rejects old styles and falls back raw', async t => {
  const f = await fixture(t, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]);
  const manager = new BuildManager(f.root), style = { instructions: 'Fixture style', evidence: [], uncertainties: [] };
  const styleHash = createHash('sha256').update(paintStyleIdentity(style)).digest('hex');
  const input: BuildInput = { root: f.root, revision: (await readBuildWorld(f.root)).revision, area: f.world.areas.patch, camera: buildCamera(f.world, 'alpha'), chrome: '', loader: '', renderKey: await renderIdentity(f.root, 'patch') };
  await manager.writePaintStyle('patch', input, style);
  async function paint(n: number, mode: BuildJob['mode'], hash = styleHash) {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const job: BuildJob = { id, area: 'patch', region: 'alpha', title: 'Patch', kind: 'paint', mode, status: 'succeeded', stage: 'paint', completedStages: [], startedAt: new Date().toISOString(), log: '', credits: [], style, styleHash: hash };
    await mkdir(join(manager.jobDirectory(id), 'art/paint'), { recursive: true });
    await manager.writeJob(job); await writeFile(join(manager.jobDirectory(id), 'input.json'), JSON.stringify(input)); return job;
  }
  const draft = await paint(1, 'draft'), detail = await paint(2, 'tiles'), stale = await paint(3, 'tiles', 'f'.repeat(64));
  await image('#00ff00').toFile(join(manager.paintDirectory(draft), 'preview.png'));
  await writeFile(join(manager.paintDirectory(draft), 'framing.json'), JSON.stringify({ span: 2, originX: 0, originY: 0 }));
  await image('#0000ff').toFile(join(manager.paintDirectory(detail), 'paint/0_0.png'));
  await image('#ffffff').toFile(join(manager.paintDirectory(stale), 'paint/2_0.png'));
  // An old final pointer must not override the editor's currently selected style.
  await writeFile(join(f.base, 'paint-selection.json'), JSON.stringify({ styleHash: 'a'.repeat(64), bbox: [], camera: {} }));
  f.world.areas.overlap = { ...f.world.areas.patch, title: 'Overlapping raw area' };
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  await cp(f.base, join(f.root, 'data/derived/overlap'), { recursive: true });
  await rm(join(f.root, 'data/derived/overlap/paint-selection.json'));
  await writeFile(join(f.root, 'data/derived/overlap/manifest.json'), JSON.stringify({ ...f.manifest, area: 'overlap' }));
  const prepared = await f.service.preparePublication(f.root, 'alpha');
  assert.deepEqual(prepared.coverage, { painted: 1, draft: 1, raw: 1 });
  const native = await sharp(join(prepared.directory, 'regions/alpha/tiles/map/8/0/0.png')).extract({ left: 256, top: 256, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(native[2] > 240 && native[0] < 15, 'overlapping raw area cannot cover the detailed blue tile');
  for (const [key, rgb] of [['0_0', [0, 0, 255]], ['1_0', [0, 255, 0]], ['2_0', [255, 0, 0]]] as const) {
    const bytes = await sharp(join(prepared.directory, `mixed/patch/paint/${key}.png`)).raw().toBuffer(); assert.deepEqual([...bytes.subarray(0, 3)], rgb);
  }
  await image('#ffffff').toFile(join(manager.paintDirectory(detail), 'paint/0_0.png'));
  await assert.rejects(f.service.deployPublication(f.root, prepared.id), /sources changed/);
  assert.equal(f.deploys(), 0);
});

test('rejects stale geometry, incomplete render tiles, modified candidates before R2 writes', async t => {
  const f = await fixture(t);
  await writeFile(join(f.base, 'manifest.json'), JSON.stringify({ ...f.manifest, camera: {} }));
  await assert.rejects(f.service.preparePublication(f.root, 'alpha'), /camera differ/);
  await writeFile(join(f.base, 'manifest.json'), JSON.stringify(f.manifest));
  await rm(join(f.base, 'render/0_0.png'));
  await assert.rejects(f.service.preparePublication(f.root, 'alpha'), /missing or corrupt/);
  await image('#ff0000').toFile(join(f.base, 'render/0_0.png'));
  const prepared = await f.service.preparePublication(f.root, 'alpha');
  await writeFile(join(prepared.directory, 'site/index.html'), 'changed');
  await assert.rejects(f.service.deployPublication(f.root, prepared.id), /assets changed/);
  f.oversized(); const large = await f.service.preparePublication(f.root, 'alpha'); assert.ok(large.bytes > 25 * 1024 * 1024);
  assert.equal(f.deploys(), 0);
});


test('retains compatible legacy painting and permits more than 20,000 assets', async t => {
  const f = await fixture(t);
  await mkdir(join(f.base, 'paint'));
  await image('#0000ff').toFile(join(f.base, 'paint/0_0.png'));
  const publication = await f.service.preparePublication(f.root, 'alpha');
  assert.deepEqual(publication.coverage, { painted: 1, draft: 0, raw: 0 });
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify({ ...f.world, defaultCity: 'beta' }) + '\n');
  await assert.rejects(f.service.deployPublication(f.root, publication.id), /Configuration changed/);
  f.excessive();
  const many = await f.service.preparePublication(f.root, 'alpha'); assert.ok(many.files > 20000);
  assert.equal(f.deploys(), 0);
});

test('rejects malformed legacy paint dimensions before export', async t => {
  const f = await fixture(t);
  await mkdir(join(f.base, 'paint'));
  await image('#0000ff', 128).toFile(join(f.base, 'paint/0_0.png'));
  await assert.rejects(f.service.preparePublication(f.root, 'alpha'), /Invalid painted tile dimensions/);
});


test('rejects legacy candidates and symlink changes before upload', async t => {
  const f = await fixture(t), prepared = await f.service.preparePublication(f.root, 'alpha');
  const file = join(prepared.directory, 'publication.json'), original = JSON.parse(await readFile(file, 'utf8'));
  const legacy = { ...original }; delete legacy.format;
  await writeFile(file, JSON.stringify(legacy));
  await assert.rejects(f.service.deployPublication(f.root, prepared.id), /Legacy static/);
  await writeFile(file, JSON.stringify(original));
  await symlink(join(f.root, 'shared/src/world.json'), join(prepared.directory, 'site/secret.json'));
  await assert.rejects(f.service.deployPublication(f.root, prepared.id), /symbolic link/);
  assert.equal(f.deploys(), 0);
});


test('missing Oxipng gives installation guidance before publication', async () => {
  const previous = process.env.OXIPNG_PATH;
  process.env.OXIPNG_PATH = '/missing-isometricworld-oxipng';
  try { await assert.rejects(optimizePng('/unused.png'), /Oxipng is required.*brew install oxipng/); }
  finally {
    if (previous === undefined) delete process.env.OXIPNG_PATH;
    else process.env.OXIPNG_PATH = previous;
  }
});

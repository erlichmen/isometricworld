import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, utimes, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { BuildManager, buildCamera } from '../server/builds.ts';
import { renderIdentity } from '../server/mixed-preview.ts';
import { useRegion, pixelToLlh } from '../../pipeline/src/camera.ts';
import { PreviewDetailLookup } from '../server/preview-details.ts';

const id = '12345678-1234-4234-8234-123456789abc';
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'preview-details-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const world = JSON.parse(await readFile(new URL('../../shared/src/world.json', import.meta.url), 'utf8'));
  const region = 'israel-center';
  world.areas.sample = { title: 'Sample', region, bbox: [32, 34, 33, 35] };
  const manager = new BuildManager(root), base = join(root, 'data/derived/sample'), raw = join(root, 'data/raw/sample');
  for (const dir of [join(root, 'shared/src'), join(base, 'height'), raw, manager.jobDirectory(id)]) await mkdir(dir, { recursive: true });
  await writeFile(join(root, 'shared/src/world.json'), JSON.stringify(world));
  const camera = buildCamera(world, region), input = { area: world.areas.sample, camera };
  await writeFile(join(manager.jobDirectory(id), 'input.json'), JSON.stringify(input));
  await writeFile(join(manager.jobDirectory(id), 'job.json'), JSON.stringify({ id, area: 'sample', region }));
  const manifest = { area: 'sample', bbox: input.area.bbox, camera, tiles: [{ x: -1, y: -1 }] };
  const manifestFile = join(base, 'manifest.json'), rawFile = join(raw, 'osm.json'), heightFile = join(base, 'height/-1_-1.png');
  const future = Date.now() / 1000 + 20;
  async function save(elements: unknown[], height = 50, alpha = 255) {
    await writeFile(rawFile, JSON.stringify({ version: 0.6, osm3s: {}, elements }));
    const value = Math.round((height + 100) * 100);
    await sharp({ create: { width: 256, height: 256, channels: 4, background: { r: value >> 8, g: value & 255, b: 0, alpha: alpha / 255 } } }).png().toFile(heightFile);
    await writeFile(manifestFile, JSON.stringify(manifest));
    await utimes(manifestFile, future, future);
    return renderIdentity(root, 'sample');
  }
  useRegion(region, world.regions[region]);
  const roof = pixelToLlh(-512, -512, 50), ground = pixelToLlh(-512, -512, 19.1);
  const ring = ([lat, lon]: number[], r = 0.00004) => [[lat-r,lon-r],[lat-r,lon+r],[lat+r,lon+r],[lat+r,lon-r],[lat-r,lon-r]].map(([lat,lon]) => ({lat,lon}));
  const building = { type: 'way', id: 1, tags: { building: 'house', name: 'Mapped house', 'addr:housenumber': '7' }, geometry: ring(roof) };
  const road = { type: 'way', id: 2, tags: { highway: 'residential', name: 'Mapped road' }, geometry: [{lat:ground[0],lon:ground[1]-.001},{lat:ground[0],lon:ground[1]+.001}] };
  const itemsFile = join(raw, 'items.json');
  const saveItems = (elements: unknown[]) => writeFile(itemsFile, JSON.stringify({ version: 0.6, osm3s: {}, elements }));
  const business = (id: number, name: string, center: number[] = roof) => ({ type: 'node', id, lat: center[0], lon: center[1], tags: { shop: 'books', name } });
  return { root, manager, world, region, save, saveItems, business, itemsFile, roof, ground, ring, building, road, manifest, manifestFile, rawFile, heightFile, future };
}

test('downloaded tenants remain separate from building name/address, deduplicate IDs and never use nearby shops', async t => {
  const f = await fixture(t), own = { ...f.building, tags: { ...f.building.tags, shop: 'mall' } };
  const first = f.business(10, 'ספרים'), second = f.business(11, '<Cafe>');
  await f.saveItems([own, first, first, second, f.business(12, 'Nearby only', [f.roof[0], f.roof[1] + .00006])]);
  const source = await f.save([own, first, f.road]);
  const details = await f.manager.previewDetails(id, -512, -512, source);
  assert.deepEqual(details?.tags, own.tags);
  assert.deepEqual(details?.businesses, [
    { osmType: 'node', osmId: 10, name: 'ספרים' }, { osmType: 'node', osmId: 11, name: '<Cafe>' },
  ]);
  const streetSource = await f.save([own, f.road], 19.1);
  const street = await f.manager.previewDetails(id, -512, -512, streetSource);
  assert.equal(street?.kind, 'street'); assert.equal(street?.businesses, undefined);
  await rm(f.itemsFile);
  const missingItemsSource = await f.save([f.building]);
  assert.equal((await f.manager.previewDetails(id, -512, -512, missingItemsSource))?.businesses, undefined);
});

test('business containment respects multipolygon holes and omits ambiguous overlapping footprints', async t => {
  const f = await fixture(t), hole = [f.roof[0], f.roof[1] - .00006], overlap = [f.roof[0], f.roof[1] + .00008];
  const building = { type: 'relation', id: 3, tags: { building: 'yes', type: 'multipolygon', name: 'Mall' }, members: [
    { type: 'way', ref: 30, role: 'outer', geometry: f.ring(f.roof, .0001) },
    { type: 'way', ref: 31, role: 'inner', geometry: f.ring(hole, .000015) },
  ] };
  await f.saveItems([
    f.business(10, 'Inside'), f.business(11, 'Courtyard', hole), f.business(12, 'Ambiguous', overlap),
    { type: 'way', id: 13, tags: { shop: 'books', name: 'Way tenant' }, geometry: f.ring([f.roof[0] + .00005, f.roof[1]], .00001) },
  ]);
  const source = await f.save([building, { ...f.building, id: 2, geometry: f.ring(overlap, .00003) }]);
  const details = await f.manager.previewDetails(id, -512, -512, source);
  assert.equal(details?.osmId, 3);
  assert.deepEqual(details?.businesses, [
    { osmType: 'node', osmId: 10, name: 'Inside' }, { osmType: 'way', osmId: 13, name: 'Way tenant' },
  ]);
});

test('optional items preserve the primary OSM building tags and footprint when IDs overlap', async t => {
  const f = await fixture(t);
  await f.saveItems([
    { ...f.building, tags: { building: 'retail', shop: 'mall', name: 'Older label', 'addr:housenumber': '99' }, geometry: f.ring([f.roof[0], f.roof[1] + .001]) },
    f.business(10, 'Contained by primary footprint'),
  ]);
  const source = await f.save([f.building]);
  const details = await f.manager.previewDetails(id, -512, -512, source);
  assert.equal(details?.osmId, f.building.id);
  assert.deepEqual(details?.tags, f.building.tags);
  assert.deepEqual(details?.businesses, [{ osmType: 'node', osmId: 10, name: 'Contained by primary footprint' }]);
});

test('business cache checks source identities, freshness and invalid data with existing bounds', async t => {
  const f = await fixture(t), lookup = new PreviewDetailLookup();
  await f.save([f.building]);
  const call = () => lookup.lookup(f.root, 'sample', f.region, f.world.regions[f.region], -512, -512, f.future * 1000);
  assert.equal((await call())?.businesses, undefined);
  await f.saveItems([f.business(10, 'Original')]);
  assert.equal((await call())?.businesses?.[0].name, 'Original');
  await f.saveItems([f.business(10, 'Updated')]);
  assert.equal((await call())?.businesses?.[0].name, 'Updated');
  await utimes(f.itemsFile, f.future + 1, f.future + 1);
  await assert.rejects(call(), { status: 409 });
  await f.saveItems([f.business(10, 'Current')]);
  await writeFile(f.itemsFile, '{');
  await assert.rejects(call(), SyntaxError);
  await f.saveItems([{ ...f.business(10, 'Invalid'), id: -1.5 }]);
  await assert.rejects(call(), /invalid element/);
});

test('height-aware negative/global coordinates pick roof before road; streets are bounded and nearby is explicit', async t => {
  const f = await fixture(t);
  let source = await f.save([f.building, f.road]);
  const roof = await f.manager.previewDetails(id, -512, -512, source);
  assert.equal(roof?.kind, 'building'); assert.equal(roof?.osmId, 1); assert.deepEqual(roof?.tags, f.building.tags);
  source = await f.save([f.building, f.road], 19.1);
  assert.equal((await f.manager.previewDetails(id, -512, -512, source))?.osmId, 2);
  const nearbyRoad = { ...f.road, geometry: f.road.geometry.map(p => ({ ...p, lat: p.lat + 5 / 111320 })) };
  source = await f.save([nearbyRoad], 19.1);
  assert.equal((await f.manager.previewDetails(id, -512, -512, source))?.nearby, true);
  source = await f.save([{ ...nearbyRoad, geometry: nearbyRoad.geometry.map(p => ({ ...p, lat: p.lat + 20 / 111320 })) }], 19.1);
  assert.equal(await f.manager.previewDetails(id, -512, -512, source), null);
  assert.equal(await f.manager.previewDetails(id, 0, 0, source), null);
});

test('building holes, missing OSM, transparent pixels and missing heights return null; corrupt data fails', async t => {
  const f = await fixture(t);
  const relation = { type: 'relation', id: 3, tags: { building: 'yes', type: 'multipolygon' }, members: [{ type: 'way', ref: 10, role: 'outer', geometry: f.ring(f.roof, .0001) }, { type: 'way', ref: 11, role: 'inner', geometry: f.ring(f.roof) }] };
  let source = await f.save([relation]);
  assert.equal(await f.manager.previewDetails(id, -512, -512, source), null);
  source = await f.save([f.building], 50, 0);
  assert.equal(await f.manager.previewDetails(id, -512, -512, source), null);
  await rm(f.rawFile);
  assert.equal(await f.manager.previewDetails(id, -512, -512, source), null);
  source = await f.save([f.building]); await rm(f.heightFile);
  assert.equal(await f.manager.previewDetails(id, -512, -512, source), null);
  source = await f.save([f.building]); await writeFile(f.rawFile, '{');
  await assert.rejects(f.manager.previewDetails(id, -512, -512, source), SyntaxError);
});

test('rejects stale keys, changed camera/bounds/coverage, refreshed raw sources and invalid inputs', async t => {
  const f = await fixture(t), source = await f.save([f.building]);
  for (const [badId, x, y, key] of [['../bad', 0, 0, source], [id, NaN, 0, source], [id, 0, Infinity, source], [id, 0, 0, 'bad']] as [string,number,number,string][]) await assert.rejects(f.manager.previewDetails(badId, x, y, key), { status: 400 });
  await assert.rejects(f.manager.previewDetails(id, -512, -512, 'a'.repeat(64)), { status: 409 });
  await utimes(f.rawFile, f.future + 1, f.future + 1);
  await assert.rejects(f.manager.previewDetails(id, -512, -512, source), { status: 409 });
  await f.save([f.building]);
  await writeFile(join(f.root, 'data/raw/sample/coverage.json'), '{}');
  await assert.rejects(f.manager.previewDetails(id, -512, -512, source), { status: 409 });
  await rm(join(f.root, 'data/raw/sample/coverage.json'));
  f.world.regions[f.region].headingDeg += 1;
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  await assert.rejects(f.manager.previewDetails(id, -512, -512, source), { status: 409 });
});

test('lookup caches stay bounded and changed local source identities invalidate cached features', async t => {
  const f = await fixture(t), lookup = new PreviewDetailLookup();
  await f.save([f.building]);
  const call = () => lookup.lookup(f.root, 'sample', f.region, f.world.regions[f.region], -512, -512, f.future * 1000);
  assert.equal((await call())?.osmId, 1);
  await f.save([{ ...f.building, id: 99 }]);
  assert.equal((await call())?.osmId, 99);
  for (let i = 0; i < 20; i++) {
    const area = `area-${i}`, raw = join(f.root, 'data/raw', area), height = join(f.root, 'data/derived', area, 'height');
    await mkdir(raw, { recursive: true }); await mkdir(height, { recursive: true });
    await copyFile(f.rawFile, join(raw, 'osm.json')); await copyFile(f.heightFile, join(height, '-1_-1.png'));
    assert.equal((await lookup.lookup(f.root, area, f.region, f.world.regions[f.region], -512, -512, f.future * 1000))?.osmId, 99);
  }
  const caches = lookup as unknown as { features: Map<string, unknown>; heights: Map<string, unknown> };
  assert.equal(caches.features.size, 4); assert.equal(caches.heights.size, 16);
});

test('rebuilt raw previews use their new grid source while paint inputs and displayed grids must still match', async t => {
  const f = await fixture(t), source = await f.save([f.building]);
  const directory = f.manager.jobDirectory(id), inputFile = join(directory, 'input.json');
  const input = JSON.parse(await readFile(inputFile, 'utf8'));
  input.renderKey = 'a'.repeat(64);
  await writeFile(inputFile, JSON.stringify(input));
  const job = { id, area: 'sample', region: f.region, previewGrid: { tiles: f.manifest.tiles, minX: -1, minY: -1, tilePixels: 1024, sourceKey: source } };
  await writeFile(join(directory, 'job.json'), JSON.stringify(job));
  assert.equal((await f.manager.previewDetails(id, -512, -512, source))?.osmId, 1, 'raw rebuild input describes the pre-build render');
  for (const kind of ['paint', 'classify']) {
    await writeFile(join(directory, 'job.json'), JSON.stringify({ ...job, kind }));
    await assert.rejects(f.manager.previewDetails(id, -512, -512, source), { status: 409 });
  }
  await writeFile(join(directory, 'job.json'), JSON.stringify({ ...job, previewGrid: { ...job.previewGrid, sourceKey: 'b'.repeat(64) } }));
  await assert.rejects(f.manager.previewDetails(id, -512, -512, source), { status: 409 });
  await writeFile(join(directory, 'job.json'), JSON.stringify({ id, area: 'sample', region: f.region }));
  assert.equal((await f.manager.previewDetails(id, -512, -512, source))?.osmId, 1, 'legacy selection snapshots may supply a current render key without a persisted job grid');
});

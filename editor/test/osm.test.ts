import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertOsm, OsmService } from '../server/osm.ts';
import { generationCoverage } from '../../pipeline/src/areas.ts';
import { useRegion } from '../../pipeline/src/camera.ts';
import type { Area, Region } from '../../shared/src/index.ts';
import { loadOsmData } from '../../pipeline/src/osm-data.ts';

const points = [{lat: 1, lon: 1}, {lat: 1, lon: 1.01}, {lat: 1.01, lon: 1.01}, {lat: 1, lon: 1}];
const response = (elements: unknown[]) => ({ version: 0.6, osm3s: { timestamp_osm_base: '2026-01-01' }, elements });
test('converts all categories with raw tags, coordinates and identifiers', () => {
  const result = convertOsm(response([
    { type: 'way', id: 1, tags: { building: 'yes', height: '12' }, geometry: points },
    { type: 'way', id: 2, tags: { highway: 'residential' }, geometry: points.slice(0, 2) },
    { type: 'node', id: 3, lat: 1, lon: 2, tags: { natural: 'tree' } },
    { type: 'way', id: 4, tags: { natural: 'water' }, geometry: points },
    { type: 'relation', id: 5, tags: { boundary: 'administrative', type: 'boundary' }, members: [{type: 'way', ref: 9, role: 'outer', geometry: points.slice(0, 2)}] },
  ]));
  assert.deepEqual(result.features.map(f => f.properties.category), ['buildings', 'roads', 'trees', 'water', 'boundaries']);
  assert.equal(result.features[0].properties.tags.height, '12');
  assert.equal(result.features[0].properties.osmId, 1);
  assert.equal(result.features[0].geometry.type, 'Polygon');
  assert.deepEqual(result.features[2].geometry.coordinates, [2, 1]);
  assert.equal(result.features[4].geometry.type, 'MultiLineString');
});
test('joins reversed relation segments and resolves referenced nodes/ways', () => {
  const result = convertOsm(response([
    { type: 'node', id: 10, lat: 1, lon: 1 }, { type: 'node', id: 11, lat: 1, lon: 1.01 },
    { type: 'way', id: 12, nodes: [10, 11] },
    { type: 'relation', id: 13, tags: { natural: 'water', type: 'multipolygon' }, members: [
      { type: 'way', ref: 12, role: 'outer' },
      { type: 'way', ref: 14, role: 'outer', geometry: [points[0], points[2], points[1]] },
    ] },
  ]));
  assert.equal(result.features[0].geometry.type, 'MultiPolygon');
  assert.deepEqual(result.features[0].geometry.coordinates, [[[ [1, 1], [1.01, 1], [1.01, 1.01], [1, 1] ]]]);
});
test('rejects remarks, missing response envelope and incomplete geometry', () => {
  assert.throws(() => convertOsm({ ...response([]), remark: 'runtime error' }), /incomplete/);
  assert.throws(() => convertOsm({ elements: [] }), /incomplete/);
  assert.throws(() => convertOsm(response([{ type: 'way', id: 1, tags: { highway: 'road' }, nodes: [8, 9] }])), /incomplete/);
  assert.throws(() => convertOsm(response([{ type: 'relation', id: 1, tags: { natural: 'water' }, members: [{ type: 'way', ref: 2, role: 'outer', geometry: points.slice(0, 2) }] }])), /incomplete/);
});
test('linear river relations preserve open member ways as MultiLineString', () => {
  const result = convertOsm(response([
    { type: 'relation', id: 20, tags: { type: 'waterway', waterway: 'river', name: 'River' }, members: [
      { type: 'way', ref: 21, role: 'main_stream', geometry: points.slice(0, 2) },
      { type: 'way', ref: 22, role: 'side_stream', geometry: points.slice(1, 3) },
    ] },
  ]));
  assert.equal(result.features[0].properties.category, 'water');
  assert.equal(result.features[0].geometry.type, 'MultiLineString');
  assert.deepEqual(result.features[0].geometry.coordinates, [[[1, 1], [1.01, 1]], [[1.01, 1], [1.01, 1.01]]]);
});
test('explicit loading refreshes shared data while preview builds reuse it without expiry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'editor-osm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const area: Area = { title: 'Sample', region: 'sample', bbox: [1, 1, 1.01, 1.01] };
  const region: Region = { title: 'Sample', origin: { lat: 1, lon: 1, h: 0 }, headingDeg: 30, country: 'Test', municipalities: [], credits: [] };
  useRegion('sample', region);
  const dir = join(root, 'data/raw/sample');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'coverage.json'), JSON.stringify(generationCoverage(area.bbox)));
  const building = { type: 'way', id: 1, tags: { building: 'yes', height: '12' }, geometry: points };
  for (const name of ['osm', 'roads', 'ground', 'items']) await writeFile(join(dir, `${name}.json`), JSON.stringify(response([building])));
  const apiKey = process.env.OVERPASS_CH_API_KEY;
  delete process.env.OVERPASS_CH_API_KEY;
  t.after(() => { if (apiKey === undefined) delete process.env.OVERPASS_CH_API_KEY; else process.env.OVERPASS_CH_API_KEY = apiKey; });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json(response([{ ...building, tags: { ...building.tags, height: '15' } }]));
  });
  const service = new OsmService({ root });
  const result = await service.load('sample', area, region);
  assert.equal(result.features.length, 1, 'features shared between datasets are deduplicated');
  assert.equal(result.features[0].properties.tags.height, '15', 'explicit loading replaces previously cached data');
  const firstRequests = requests;
  assert.ok(firstRequests > 0);
  await loadOsmData(dir, generationCoverage(area.bbox));
  assert.equal(requests, firstRequests, 'builds reuse loaded data without downloading again');
  assert.deepEqual(await service.load('sample', area, region), result);
  assert.ok(requests > firstRequests, 'another explicit click downloads fresh data');
  await assert.rejects(service.load('../escape', area, region), /Invalid area/);
  await assert.rejects(service.load('sample', { ...area, bbox: [0, 0, 1, 1] }, region), /limited/);
  await assert.rejects(service.load('sample', { ...area, bbox: [1, 1, 0, 0] }, region), /bbox/);
  await writeFile(join(dir, 'osm.json'), JSON.stringify({ elements: [] }));
  assert.deepEqual(await service.load('sample', area, region), result, 'an explicit load replaces a damaged cache');
});

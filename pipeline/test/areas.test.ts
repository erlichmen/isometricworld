import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REGIONS } from '../../shared/src/index.ts';
import { areaPolygon, areaTiles, generationCoverage, insideDistance, GROUND_H, EDGE_FADE_PX } from '../src/areas.ts';
import { CAMERA, llhToPixel, pixelToLlh, useRegion } from '../src/camera.ts';

test('generation covers the selection, fade, full edge tiles and elevated surroundings at every heading', () => {
  const original = structuredClone(REGIONS);
  for (const headingDeg of [0, 20, 45, 90, 180, 270, 340]) {
    const region = { ...REGIONS['israel-center'], headingDeg };
    useRegion('draft-region', region);
    const bbox: [number, number, number, number] = [32.063, 34.771, 32.066, 34.776];
    const saved = [...bbox];
    const coverage = generationCoverage(bbox);
    const tiles = areaTiles(bbox);
    const [x0, y0] = coverage.outline[0], [x1, y1] = coverage.outline[2];
    assert.equal(tiles.length, (x1 - x0) * (y1 - y0) / CAMERA.tile ** 2);
    for (const point of areaPolygon(bbox)) assert.ok(insideDistance(point, coverage.outline) >= EDGE_FADE_PX - 1e-6);
    for (const point of coverage.outline) {
      assert.ok(point.every(v => v % CAMERA.tile === 0));
      for (const height of [GROUND_H, GROUND_H + 600]) {
        const [lat, lon] = pixelToLlh(...point, height);
        const projected = llhToPixel(lat, lon, height);
        assert.ok(Math.hypot(projected[0] - point[0], projected[1] - point[1]) < 0.001);
        assert.ok(lat >= coverage.bbox[0] && lat <= coverage.bbox[2]);
        assert.ok(lon >= coverage.bbox[1] && lon <= coverage.bbox[3]);
      }
    }
    assert.deepEqual(bbox, saved);
    assert.ok(tiles.some(([x, y]) => x < 0 || y < 0));
  }
  assert.deepEqual(REGIONS, original, 'draft cameras must not change saved definitions');
  useRegion('israel-center');
});

test('a selection smaller than one tile still generates full coverage', () => {
  useRegion('israel-center');
  const bbox: [number, number, number, number] = [32.064, 34.775, 32.064001, 34.775001];
  const coverage = generationCoverage(bbox);
  assert.ok(areaTiles(bbox).length > 0);
  for (const point of areaPolygon(bbox)) assert.ok(insideDistance(point, coverage.outline) >= EDGE_FADE_PX);
});

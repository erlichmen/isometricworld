import test from 'node:test';
import assert from 'node:assert/strict';
import { projectLocation } from '../src/scripts/projection.ts';
import { axes, CAMERA, llhToPixel, useRegion } from '../../pipeline/src/camera.ts';
import { REGIONS } from '../../shared/src/index.ts';

test('published projection matches pipeline at a camera absent from current config', () => {
  const region = { ...REGIONS['israel-center'], origin: { lat: 51.5, lon: -0.12, h: 7 }, headingDeg: 123 };
  useRegion('published-only', region);
  const { right, up } = axes();
  const matrix = [right.map(n => n / CAMERA.mpp), up.map(n => -n / CAMERA.mpp)];
  for (const [lat, lon, height] of [[51.5, -0.12, 7], [51.51, -0.13, 25], [51.4, -0.1, 80]]) {
    const expected = llhToPixel(lat, lon, height);
    const actual = projectLocation(lat, lon, height, region.origin, matrix);
    assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 1e-8);
  }
});

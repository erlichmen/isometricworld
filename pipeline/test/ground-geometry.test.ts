import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simplifyLine, simplifyRing } from '../src/ground-geometry.ts';

test('roundabout centerlines retain their closed loop and central island', () => {
  const circle: [number, number][] = Array.from({ length: 32 }, (_, i) => [10 * Math.cos(i * Math.PI / 16), 10 * Math.sin(i * Math.PI / 16)]);
  circle.push(circle[0]);
  const result = simplifyLine(circle, 0.3);
  assert.ok(result.length > 8, 'a circular road must not collapse to its coincident endpoints');
  assert.deepEqual(result[0], result.at(-1));
  assert.ok(result.some(([x]) => x < -9) && result.some(([y]) => y > 9) && result.some(([y]) => y < -9));
  const area = Math.abs(result.slice(1).reduce((sum, [x, y], i) => sum + result[i][0] * y - x * result[i][1], 0)) / 2;
  assert.ok(area > 290 && area < 320, `roundabout area was distorted: ${area}`);
});

test('open approaches and fragmented roundabout arcs keep their endpoints', () => {
  assert.deepEqual(simplifyLine([[0, 0], [5, 0.1], [10, 0]], 0.3), [[0, 0], [10, 0]]);
  const arc: [number, number][] = [[10, 0], [7, 7], [0, 10], [-7, 7], [-10, 0]];
  assert.deepEqual(simplifyLine(arc, 0.3), arc);
  assert.deepEqual(simplifyRing([[1, 1], [1, 1], [1, 1]], 0.3), []);
});

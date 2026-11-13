import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parkingBays } from '../page/parking.ts';

test('parking rows have car-sized bays and clear six-metre driving aisles', () => {
  const bays = parkingBays([[0, 0], [31, 0], [31, 23], [0, 23], [0, 0]]);
  assert.equal(bays.length, 24);
  assert.deepEqual(bays[0], [[0.5, 5.5], [0.5, 0.5], [3, 0.5], [3, 5.5]]);
  assert.equal(bays[12][1][1] - bays[0][0][1], 6);
  for (const bay of bays) for (const [x, y] of bay) assert.ok(x > 0 && x < 31 && y > 0 && y < 23);
});

test('parking markings rotate with the mapped lot and skip unusably narrow areas', () => {
  const rotated = parkingBays([[100, 200], [100, 231], [77, 231], [77, 200], [100, 200]]);
  assert.equal(rotated.length, 24);
  assert.deepEqual(rotated[0], [[94.5, 200.5], [99.5, 200.5], [99.5, 203], [94.5, 203]]);
  assert.deepEqual(parkingBays([[0, 0], [30, 0], [30, 5], [0, 5]]), []);
  assert.deepEqual(parkingBays([]), []);
  assert.deepEqual(parkingBays([[1, 1], [1, 1], [1, 1]]), []);
});

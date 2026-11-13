import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildPlaygrounds, playgroundSites } from '../page/playgrounds.ts';

test('equipment sites stay clear of boundaries, holes, concavities and each other', () => {
  const sites = playgroundSites([
    [[0, 0], [40, 0], [40, 40], [0, 40]],
    [[12, 12], [28, 12], [28, 28], [12, 28]],
  ]);
  assert.equal(sites.length, 3);
  for (const [i, [x, y]] of sites.entries()) {
    assert.ok(x >= 3.5 && x <= 36.5 && y >= 3.5 && y <= 36.5);
    assert.ok(x <= 8.5 || x >= 31.5 || y <= 8.5 || y >= 31.5);
    for (const other of sites.slice(i + 1)) assert.ok(Math.hypot(x - other[0], y - other[1]) >= 8);
  }
  const concave = playgroundSites([[[0, 0], [30, 0], [30, 30], [22, 30], [22, 8], [8, 8], [8, 30], [0, 30]]]);
  assert.ok(concave.length > 0);
  assert.ok(concave.every(([x, y]) => x <= 4.5 || x >= 25.5 || y <= 4.5));
  assert.deepEqual(playgroundSites([[[0, 0], [20, 0], [20, 6], [0, 6]]]), []);
  assert.deepEqual(playgroundSites([]), []);
});

test('play equipment has metre-scale 3D geometry on terrain, separate from buildings', () => {
  const group = buildPlaygrounds([
    { k: 'playground', r: [[[0, 0], [40, 0], [40, 40], [0, 40]]] },
    { k: 'park', r: [[[50, 50], [90, 50], [90, 90], [50, 90]]] },
  ], () => 17);
  assert.equal(group.children.length, 3, 'slide, swing and climbing frame');
  for (const equipment of group.children) {
    const bounds = new THREE.Box3().setFromObject(equipment);
    assert.ok(bounds.min.z >= 16.8 && bounds.min.z <= 17.2);
    assert.ok(bounds.max.z > 19 && bounds.max.z < 20.5);
    assert.ok(bounds.max.x - bounds.min.x < 6 && bounds.max.y - bounds.min.y < 6);
    assert.ok(equipment.children.every(child => child instanceof THREE.Mesh));
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectedPaintTiles, paintTileAt, paintWindows } from '../src/paint-tiles.ts';

test('selection uses unique actual render tiles and rejects malformed, duplicate and unknown coordinates', () => {
  const tiles = [{ x: -2, y: 3 }, { x: 0, y: 3 }];
  assert.deepEqual(selectedPaintTiles([...tiles].reverse(), tiles), tiles);
  for (const value of [[], null, [{ x: -2.5, y: 3 }], [{ x: -1, y: 3 }], [tiles[0], tiles[0]], [{ ...tiles[0], path: '/tmp/private' }]])
    assert.throws(() => selectedPaintTiles(value, tiles));
  const grid = { tiles, minX: -2, minY: 3, tilePixels: 2560, sourceKey: 'fixture' };
  assert.deepEqual(paintTileAt(grid, 20, 20), tiles[0]);
  assert.equal(paintTileAt(grid, 2560, 20), undefined, 'sparse cell is not a render tile');
  assert.deepEqual(paintTileAt(grid, 5121, 20), tiles[1]);
  assert.equal(paintTileAt(grid, -1, 20), undefined);
});


test('painting windows cover the actual sparse tiles and deduplicate overlaps', () => {
  assert.equal(paintWindows([]).length, 0);
  assert.equal(paintWindows([{ x: 0, y: 0 }]).length, 9);
  assert.equal(paintWindows([{ x: 0, y: 0 }, { x: 1, y: 0 }]).length, 12);
  assert.equal(paintWindows([{ x: 0, y: 0 }, { x: 0, y: 0 }]).length, 9);
  const sparse = paintWindows([{ x: 0, y: 0 }, { x: 3, y: 0 }]);
  assert.equal(sparse.length, 15);
  assert.ok(sparse.every(([x]) => x !== 2), 'empty gap does not acquire painting windows');
  assert.deepEqual(paintWindows([{ x: -1, y: -1 }]), [[-2, -2], [-1, -2], [-2, -1], [-1, -1]]);
});

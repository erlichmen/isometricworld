import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { previewPyramid, previewDzi, renderPreviewTile } from '../server/preview-tiles.ts';

test('detail pyramid retains native pixels, joins negative-coordinate tiles and handles level edges', async t => {
  const base = await mkdtemp(join(tmpdir(), 'detail-preview-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  await mkdir(join(base, 'render-detail'));
  const stripe = Buffer.from('<svg width="2560" height="2560"><rect x="7" width="1" height="2560" fill="blue"/></svg>');
  await sharp({ create: { width: 2560, height: 2560, channels: 3, background: '#ff0000' } }).composite([{ input: stripe }]).png().toFile(join(base, 'render-detail/-1_2.png'));
  await sharp({ create: { width: 2560, height: 2560, channels: 3, background: '#00ff00' } }).png().toFile(join(base, 'render-detail/0_2.png'));
  const p = previewPyramid([{ x: -1, y: 2 }, { x: 0, y: 2 }], 2560, 'render-detail');
  assert.deepEqual([p.width, p.height, p.maxLevel], [5120, 2560, 13]);
  assert.match(previewDzi(p), /TileSize="512".*Width="5120" Height="2560"/);
  const native = await sharp(await renderPreviewTile(base, p, 13, 0, 0)).removeAlpha().raw().toBuffer();
  assert.ok(native[7 * 3 + 2] > native[7 * 3], 'single native-pixel blue stripe survives');
  const seam = await sharp(await renderPreviewTile(base, p, 12, 2, 0)).removeAlpha().raw().toBuffer();
  assert.ok(seam[100 * 3] > 200 && seam[400 * 3 + 1] > 200, 'preview tile spans both source tiles');
  const edge = await sharp(await renderPreviewTile(base, p, 11, 2, 1)).metadata();
  assert.deepEqual([edge.width, edge.height], [256, 128]);
  for (const request of [[14, 0, 0], [-1, 0, 0], [13, -1, 0], [13, 10, 0], [13, 0, 5], [13, 0.5, 0], [Infinity, 0, 0]])
    await assert.rejects(renderPreviewTile(base, p, ...request as [number, number, number]), /Invalid preview tile/);
});

test('sparse layouts leave missing geographical tiles blank and reject unsafe dimensions', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sparse-preview-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const p = previewPyramid([{ x: -2, y: -1 }, { x: 0, y: -1 }], 1024, 'render');
  const missing = await sharp(await renderPreviewTile(base, p, p.maxLevel, 2, 0)).raw().toBuffer();
  assert.deepEqual([...missing.subarray(0, 3)], [229, 225, 215]);
  assert.throws(() => previewPyramid([], 2560, 'render-detail'));
  assert.throws(() => previewPyramid([{ x: NaN, y: 0 }], 2560, 'render-detail'));
  assert.throws(() => previewPyramid([{ x: -10000000, y: 0 }, { x: 10000000, y: 0 }], 2560, 'render-detail'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { withPaintedSigns } from '../src/paint-signs.ts';
import { preparePaintInput } from '../src/paint-input.ts';

test('exact sign pixels are restored after painting, with transparent occlusion and legacy fallback', async t => {
  const root = await mkdtemp(join(tmpdir(), 'paint-signs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'signs.png');
  const base = () => sharp({ create: { width: 8, height: 8, channels: 4, background: '#abcabc' } });
  const rgba = Buffer.alloc(8 * 8 * 4);
  rgba.set([20, 90, 60, 255], (3 * 8 + 5) * 4);
  await sharp(rgba, { raw: { width: 8, height: 8, channels: 4 } }).png().toFile(file);
  const result = await (await withPaintedSigns(base(), file)).raw().toBuffer();
  assert.deepEqual([...result.subarray((3 * 8 + 5) * 4, (3 * 8 + 5) * 4 + 4)], [20, 90, 60, 255]);
  assert.deepEqual([...result.subarray(0, 4)], [171, 202, 188, 255]);
  assert.deepEqual(await (await withPaintedSigns(base(), join(root, 'missing.png'))).raw().toBuffer(), await base().raw().toBuffer());
});

test('preview signs use the same framing in drafts and single-tile tests, including negative tile coordinates', async t => {
  const root = await mkdtemp(join(tmpdir(), 'preview-signs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['render', 'height', 'signs', 'draft', 'test']) await mkdir(join(root, dir));
  const tiles = [{ x: -1, y: 0 }, { x: 0, y: 0 }];
  for (const tile of tiles) {
    const key = `${tile.x}_${tile.y}.png`;
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#aaaaaa' } }).png().toFile(join(root, 'render', key));
    await sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 46, g: 134, b: 0, alpha: 1 } } }).png().toFile(join(root, 'height', key));
    await sharp({ create: { width: 1024, height: 1024, channels: 4, background: tile.x === -1 ? '#ff0000' : '#00ff00' } }).png().toFile(join(root, 'signs', key));
  }
  await preparePaintInput(root, tiles, join(root, 'draft'), 'draft');
  const { data, info } = await sharp(join(root, 'draft', 'signs.png')).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  assert.deepEqual(at(20, 20), [255, 0, 0, 255]);
  assert.deepEqual(at(800, 20), [0, 255, 0, 255]);
  assert.deepEqual(at(20, 800), [0, 0, 0, 0]);
  const framing = await preparePaintInput(root, tiles, join(root, 'test'), 'test');
  assert.equal(framing.span, 1);
  assert.equal(framing.tile?.x, -1);
  const first = await sharp(join(root, 'test', 'signs.png')).raw().toBuffer();
  assert.deepEqual([...first.subarray(0, 4)], [255, 0, 0, 255]);
});

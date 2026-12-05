import { join } from 'node:path';
import sharp from 'sharp';
import { writeAtomic } from './paths.ts';

export interface RenderedTile { color: string; height: string; signs: string }

export async function writeRenderedTile(directory: string, x: number, y: number, image: RenderedTile, size: number) {
  const name = `${x}_${y}.png`;
  const color = Buffer.from(image.color.split(',')[1], 'base64');
  const signs = Buffer.from(image.signs.split(',')[1], 'base64');
  const height = Buffer.from(image.height, 'base64');
  if (height.length !== 256 * 256 * 4) throw new Error('Invalid height pass');
  if (size === 2560) {
    await writeAtomic(sharp(color).resize(size, size, { kernel: 'lanczos3' }).png({ compressionLevel: 6 }), join(directory, 'render-detail', name));
    await writeAtomic(sharp(signs).resize(size, size).png(), join(directory, 'signs-detail', name));
  }
  await writeAtomic(sharp(signs).resize(1024, 1024).png(), join(directory, 'signs', name));
  await writeAtomic(sharp(color).resize(1024, 1024, { kernel: 'lanczos3' }).png({ compressionLevel: 6 }), join(directory, 'render', name));
  // GPU readback is bottom-up for both backends.
  await writeAtomic(sharp(height, { raw: { width: 256, height: 256, channels: 4 } }).flip().png(), join(directory, 'height', name));
}

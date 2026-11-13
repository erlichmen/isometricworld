import { existsSync } from 'node:fs';
import sharp, { type Sharp } from 'sharp';

/** Restore exact, already projected/occluded signboards after warping and window blending. */
export async function withPaintedSigns(image: Sharp, signs: string): Promise<Sharp> {
  if (!existsSync(signs)) return image; // legacy areas have no sign pass
  return sharp(await image.png().toBuffer()).composite([{ input: signs }]);
}

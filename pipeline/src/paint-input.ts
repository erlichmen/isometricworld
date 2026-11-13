import { existsSync } from "node:fs";
import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { readHeights, SEA_H } from "./heights.ts";

export type RenderTile = { x: number; y: number };

/** Compose directly at preview size so a city-wide overview never allocates a full-resolution mosaic. */
export async function preparePaintInput(base: string, tiles: RenderTile[], output: string, mode: "draft" | "test") {
  if (!tiles.length || tiles.some(t => !Number.isSafeInteger(t.x) || !Number.isSafeInteger(t.y))) throw new Error("Invalid or empty render manifest");
  const xs = tiles.map(t => t.x), ys = tiles.map(t => t.y);
  const minX = Math.min(...xs), minY = Math.min(...ys), maxX = Math.max(...xs), maxY = Math.max(...ys);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const selected = mode === "test" ? [tiles.reduce((a, b) => Math.hypot(a.x - cx, a.y - cy) <= Math.hypot(b.x - cx, b.y - cy) ? a : b)] : tiles;
  const span = mode === "test" ? 1 : Math.max(maxX - minX + 1, maxY - minY + 1);
  const originX = mode === "test" ? selected[0].x : minX, originY = mode === "test" ? selected[0].y : minY;
  const size = 1024, composites: OverlayOptions[][] = [[], [], []];
  for (const tile of selected) {
    const render = join(base, "render", `${tile.x}_${tile.y}.png`), height = join(base, "height", `${tile.x}_${tile.y}.png`);
    if (!existsSync(render) || !existsSync(height)) throw new Error(`Missing render/height tile ${tile.x}_${tile.y}`);
    const left = Math.floor((tile.x - originX) * size / span), top = Math.floor((tile.y - originY) * size / span);
    const width = Math.max(1, Math.floor((tile.x - originX + 1) * size / span) - left);
    const tileHeight = Math.max(1, Math.floor((tile.y - originY + 1) * size / span) - top);
    if (left >= size || top >= size) continue;
    const heights = await readHeights(height), sorted = [...heights].filter(Number.isFinite).sort((a, b) => a - b);
    const ground = sorted[Math.floor(sorted.length * 0.05)] ?? SEA_H;
    const pixels = Buffer.from(Array.from(heights, value => Number.isFinite(value) ? Math.max(0, Math.min(255, Math.sqrt(Math.max(0, value - ground) / 60) * 255)) : 0));
    const side = Math.sqrt(heights.length);
    for (const [index, image] of [sharp(render), sharp(pixels, { raw: { width: side, height: side, channels: 1 } })].entries())
      composites[index].push({ input: await image.resize(Math.min(width, size - left), Math.min(tileHeight, size - top), { fit: "fill" }).png().toBuffer(), left, top });
    const signs = join(base, 'signs', `${tile.x}_${tile.y}.png`);
    if (existsSync(signs)) composites[2].push({ input: await sharp(signs).resize(Math.min(width, size - left), Math.min(tileHeight, size - top), { fit: 'fill' }).png().toBuffer(), left, top });
  }
  for (const [index, name] of ["input.png", "height.png", 'signs.png'].entries())
    await sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: index === 2 ? 0 : 1 } } }).composite(composites[index]).png().toFile(join(output, name));
  return { span, originX, originY, tile: mode === "test" ? selected[0] : undefined };
}

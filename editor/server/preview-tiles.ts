import sharp, { type OverlayOptions } from 'sharp';
import { join } from 'node:path';
import { EditorError } from './store.ts';

export type PreviewPyramid = {
  tiles: { x: number; y: number }[]; source: 'render' | 'render-detail'; tilePixels: number;
  minX: number; minY: number; width: number; height: number; maxLevel: number;
  painted?: Record<string, string>;
  overview?: { file: string; originX: number; originY: number; span: number };
};
export const PREVIEW_TILE_SIZE = 512;

export function previewPyramid(tiles: PreviewPyramid['tiles'], tilePixels: number, source: PreviewPyramid['source'], layers: Pick<PreviewPyramid, 'painted' | 'overview'> = {}): PreviewPyramid {
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > 100000 || tiles.some(t => !t || !Number.isSafeInteger(t.x) || !Number.isSafeInteger(t.y) || Math.abs(t.x) > 10000000 || Math.abs(t.y) > 10000000)
    || new Set(tiles.map(t => `${t.x}_${t.y}`)).size !== tiles.length
    || ![1024, 2560].includes(tilePixels) || !['render', 'render-detail'].includes(source)) throw new Error('Invalid preview pyramid');
  const xs = tiles.map(t => t.x), ys = tiles.map(t => t.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const width = (Math.max(...xs) - minX + 1) * tilePixels, height = (Math.max(...ys) - minY + 1) * tilePixels;
  if (width > 2 ** 31 - 1 || height > 2 ** 31 - 1) throw new Error('Preview bounds are too large');
  const keys = new Set(tiles.map(t => `${t.x}_${t.y}`));
  if (layers.painted && Object.entries(layers.painted).some(([key, file]) => !keys.has(key) || !/^painted\/[a-f0-9]{24}\.png$/.test(file))) throw new Error('Invalid painted preview source');
  const overview = layers.overview;
  if (overview && (!/^overview\/[a-f0-9]{24}\.png$/.test(overview.file) || ![overview.originX, overview.originY, overview.span].every(Number.isSafeInteger) || overview.span < 1)) throw new Error('Invalid preview overview');
  return { tiles, source, tilePixels, minX, minY, width, height, maxLevel: Math.ceil(Math.log2(Math.max(width, height))), ...layers };
}

export function previewDzi(p: PreviewPyramid) {
  return `<?xml version="1.0" encoding="UTF-8"?><Image xmlns="http://schemas.microsoft.com/deepzoom/2008" TileSize="${PREVIEW_TILE_SIZE}" Overlap="0" Format="webp"><Size Width="${p.width}" Height="${p.height}"/></Image>`;
}

export async function previewOverview(base: string, p: PreviewPyramid) {
  const level = Math.min(p.maxLevel, 12), scale = 2 ** (p.maxLevel - level);
  const width = Math.ceil(p.width / scale), height = Math.ceil(p.height / scale), images: OverlayOptions[] = [];
  for (let row = 0; row * PREVIEW_TILE_SIZE < height; row++) for (let column = 0; column * PREVIEW_TILE_SIZE < width; column++)
    images.push({ input: await renderPreviewTile(base, p, level, column, row), left: column * PREVIEW_TILE_SIZE, top: row * PREVIEW_TILE_SIZE });
  return sharp({ create: { width, height, channels: 3, background: '#e5e1d7' } }).composite(images);
}

export async function renderPreviewTile(base: string, p: PreviewPyramid, level: number, column: number, row: number): Promise<Buffer> {
  if (![level, column, row].every(Number.isSafeInteger) || level < 0 || level > p.maxLevel || column < 0 || row < 0) throw new EditorError('Invalid preview tile');
  const scale = 2 ** (p.maxLevel - level);
  const levelWidth = Math.ceil(p.width / scale), levelHeight = Math.ceil(p.height / scale);
  const left = column * PREVIEW_TILE_SIZE, top = row * PREVIEW_TILE_SIZE;
  if (left >= levelWidth || top >= levelHeight) throw new EditorError('Invalid preview tile');
  const width = Math.min(PREVIEW_TILE_SIZE, levelWidth - left), height = Math.min(PREVIEW_TILE_SIZE, levelHeight - top);
  const images: OverlayOptions[] = [];
  for (const tile of p.tiles) {
    const x0 = Math.round((tile.x - p.minX) * p.tilePixels / scale), x1 = Math.round((tile.x - p.minX + 1) * p.tilePixels / scale);
    const y0 = Math.round((tile.y - p.minY) * p.tilePixels / scale), y1 = Math.round((tile.y - p.minY + 1) * p.tilePixels / scale);
    const a = Math.max(left, x0), b = Math.min(left + width, x1), c = Math.max(top, y0), d = Math.min(top + height, y1);
    if (b <= a || d <= c) continue;
    const painted = p.painted?.[`${tile.x}_${tile.y}`], overview = p.overview;
    const useOverview = !painted && overview && tile.x >= overview.originX && tile.y >= overview.originY && tile.x < overview.originX + overview.span && tile.y < overview.originY + overview.span;
    const pixels = painted || useOverview ? 1024 : p.tilePixels;
    const span = useOverview ? overview.span : 1;
    const ox = useOverview ? tile.x - overview.originX : 0, oy = useOverview ? tile.y - overview.originY : 0;
    const sx = Math.floor((ox + (a - x0) / (x1 - x0)) * pixels / span), sy = Math.floor((oy + (c - y0) / (y1 - y0)) * pixels / span);
    const ex = Math.min(pixels, Math.ceil((ox + (b - x0) / (x1 - x0)) * pixels / span)), ey = Math.min(pixels, Math.ceil((oy + (d - y0) / (y1 - y0)) * pixels / span));
    const file = painted ?? (useOverview ? overview.file : join(p.source, `${tile.x}_${tile.y}.png`));
    const input = await sharp(join(base, file), { failOn: 'warning' })
      .extract({ left: sx, top: sy, width: ex - sx, height: ey - sy }).resize(b - a, d - c, { fit: 'fill' }).png().toBuffer();
    images.push({ input, left: a - left, top: c - top });
  }
  return sharp({ create: { width, height, channels: 3, background: '#e5e1d7' } }).composite(images).webp({ lossless: true }).toBuffer();
}

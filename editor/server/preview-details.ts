import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { pixelToLlh, useRegion } from '../../pipeline/src/camera.ts';
import { readHeights } from '../../pipeline/src/heights.ts';
import { roadWidth } from '../../pipeline/src/roadspec.ts';
import type { Region } from '../../shared/src/index.ts';
import { convertOsm, type FeatureCollection } from './osm.ts';
import { EditorError } from './store.ts';

export type PreviewDetails = {
  kind: 'building' | 'street'; osmType: 'node' | 'way' | 'relation'; osmId: number;
  tags: Record<string, string>; nearby?: boolean;
};
type Point = [number, number];
type Feature = FeatureCollection['features'][number];
type Indexed = { feature: Feature; bounds: number[] };
const stale = () => new EditorError('Preview sources changed. Rebuild or reload the preview.', 409);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const identity = (stamp: { mtimeMs: number; ctimeMs: number; size: number }) => `${stamp.mtimeMs}:${stamp.ctimeMs}:${stamp.size}`;

function contains(ring: Point[], [x, y]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
function distance(line: Point[], point: Point) {
  const mx = 111320 * Math.cos(point[1] * Math.PI / 180), my = 111320;
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = [(line[i - 1][0] - point[0]) * mx, (line[i - 1][1] - point[1]) * my];
    const b = [(line[i][0] - point[0]) * mx, (line[i][1] - point[1]) * my];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(a[0] + t * dx, a[1] + t * dy));
  }
  return best;
}
function result(feature: Feature, kind: PreviewDetails['kind'], nearby = false): PreviewDetails {
  return { kind, osmType: feature.properties.osmType as PreviewDetails['osmType'], osmId: feature.properties.osmId, tags: feature.properties.tags, ...(nearby ? { nearby: true } : {}) };
}

/** Local files only. Entries are bounded and their file identity is checked on every lookup. */
export class PreviewDetailLookup {
  private features = new Map<string, { key: string; value: Indexed[] }>();
  private heights = new Map<string, { key: string; value: Float32Array }>();
  private remember<T>(cache: Map<string, T>, file: string, value: T, limit: number) {
    cache.delete(file); cache.set(file, value);
    while (cache.size > limit) cache.delete(cache.keys().next().value!);
    return value;
  }
  private async sources(file: string, renderTime: number): Promise<Indexed[]> {
    let stamp;
    try { stamp = await stat(file); } catch (error) { if (missing(error)) return []; throw error; }
    if (stamp.mtimeMs > renderTime || stamp.ctimeMs > renderTime) throw stale();
    if (stamp.size > 64 * 1024 * 1024) throw new Error('Downloaded OSM file exceeds preview lookup limit');
    const key = identity(stamp);
    const saved = this.features.get(file);
    if (saved?.key === key) return saved.value;
    const data = convertOsm(JSON.parse(await readFile(file, 'utf8')));
    if (identity(await stat(file)) !== key) throw stale();
    if (data.features.length > 100000) throw new Error('Too many downloaded OSM features');
    const value = data.features.filter(f => ['buildings', 'roads'].includes(f.properties.category)).map(feature => {
      const points: Point[] = [];
      const visit = (coordinates: unknown) => {
        const c = coordinates as unknown[];
        if (typeof c[0] === 'number') points.push(c as Point); else for (const child of c) visit(child);
      };
      visit(feature.geometry.coordinates);
      const bounds = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of points) { bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y); bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y); }
      return { feature, bounds };
    });
    return this.remember(this.features, file, { key, value }, 4).value;
  }
  async lookup(root: string, area: string, region: string, camera: Region, x: number, y: number, renderTime: number): Promise<PreviewDetails | null> {
    const raw = join(root, 'data/raw', area), file = join(root, 'data/derived', area, 'height', `${Math.floor(x / 1024)}_${Math.floor(y / 1024)}.png`);
    const features = (await Promise.all(['osm.json', 'roads.json'].map(name => this.sources(join(raw, name), renderTime)))).flat();
    if (!features.length) return null;
    let stamp;
    try { stamp = await stat(file); } catch (error) { if (missing(error)) return null; throw error; }
    if (stamp.mtimeMs > renderTime || stamp.ctimeMs > renderTime) throw stale();
    const key = identity(stamp);
    let heights = this.heights.get(file);
    if (heights?.key !== key) {
      const metadata = await sharp(file).metadata();
      if (metadata.width !== 256 || metadata.height !== 256) throw new Error('Invalid preview height dimensions');
      heights = this.remember(this.heights, file, { key, value: await readHeights(file) }, 16);
      if (identity(await stat(file)) !== key) { this.heights.delete(file); throw stale(); }
    }
    const px = Math.floor((x - Math.floor(x / 1024) * 1024) / 4), py = Math.floor((y - Math.floor(y / 1024) * 1024) / 4);
    const height = heights.value[py * 256 + px];
    if (!Number.isFinite(height)) return null;
    // No awaits between selecting this saved camera and completing the inverse.
    useRegion(region, camera);
    const [lat, lon] = pixelToLlh(x, y, height), point: Point = [lon, lat];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const padY = 33 / 111320, padX = padY / Math.max(0.000001, Math.cos(lat * Math.PI / 180));
    const candidates = features.filter(({ bounds: b }) => lon >= b[0] - padX && lon <= b[2] + padX && lat >= b[1] - padY && lat <= b[3] + padY);
    for (const { feature: f } of candidates) {
      if (f.properties.category !== 'buildings') continue;
      const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates as Point[][]] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates as Point[][][] : [];
      if (polygons.some(p => contains(p[0], point) && !p.slice(1).some(h => contains(h, point)))) return result(f, 'building');
    }
    let street: { feature: Feature; distance: number; half: number } | undefined;
    for (const { feature: f } of candidates) {
      if (f.properties.category !== 'roads' || f.geometry.type !== 'LineString' || f.properties.tags.area === 'yes') continue;
      const half = Math.min(30, roadWidth(f.properties.tags) / 2 || 1);
      const d = distance(f.geometry.coordinates as Point[], point);
      if (d <= half + 3 && (!street || d < street.distance)) street = { feature: f, distance: d, half };
    }
    return street ? result(street.feature, 'street', street.distance > street.half) : null;
  }
}

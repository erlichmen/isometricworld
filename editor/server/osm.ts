import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { Area, Region } from '../../shared/src/index.ts';
import { loadOsmData } from '../../pipeline/src/osm-data.ts';
import { generationCoverage } from '../../pipeline/src/areas.ts';
import { useRegion } from '../../pipeline/src/camera.ts';
import { validateBbox } from '../../shared/src/validate.ts';
import { EditorError, rootPath } from './store.ts';

type Point = [number, number];
type Element = { type: 'node' | 'way' | 'relation'; id: number; lat?: number; lon?: number; tags?: Record<string, string>; nodes?: number[]; geometry?: { lat: number; lon: number }[]; members?: { type: string; ref: number; role: string; geometry?: {lat: number; lon: number}[] }[] };
type Category = 'buildings' | 'roads' | 'trees' | 'water' | 'boundaries';
export interface FeatureCollection { type: 'FeatureCollection'; features: { type: 'Feature'; geometry: { type: string; coordinates: unknown }; properties: { osmType: string; osmId: number; category: Category; tags: Record<string, string> } }[] }
const LIMIT = 20 * 1024 * 1024;
function fail(message: string): never { throw new EditorError(message, 502); }
function category(tags: Record<string, string>): Category | undefined {
  if (tags.building && tags.building !== 'no') return 'buildings';
  if (tags.highway) return 'roads';
  if (tags.natural === 'tree' || tags.natural === 'tree_row' || tags.landuse === 'forest' || tags.natural === 'wood') return 'trees';
  if (tags.natural === 'water' || tags.natural === 'coastline' || tags.water || tags.waterway) return 'water';
  if (tags.boundary) return 'boundaries';
}
function point(value: { lat?: number; lon?: number }): Point {
  if (!Number.isFinite(value.lat) || !Number.isFinite(value.lon) || Math.abs(value.lat!) > 90 || Math.abs(value.lon!) > 180) fail('OSM response contains incomplete coordinates.');
  return [value.lon!, value.lat!];
}
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
function rings(lines: Point[][]): Point[][] {
  const remaining = lines.map(line => [...line]);
  const result: Point[][] = [];
  while (remaining.length) {
    const ring = remaining.shift()!;
    while (!same(ring[0], ring.at(-1)!)) {
      const i = remaining.findIndex(line => same(ring.at(-1)!, line[0]) || same(ring.at(-1)!, line.at(-1)!));
      if (i < 0) fail('OSM relation has incomplete polygon geometry.');
      const line = remaining.splice(i, 1)[0];
      if (!same(ring.at(-1)!, line[0])) line.reverse();
      ring.push(...line.slice(1));
    }
    if (ring.length < 4) fail('OSM polygon is incomplete.');
    result.push(ring);
  }
  return result;
}
function contains(ring: Point[], [x, y]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
export function convertOsm(value: unknown): FeatureCollection {
  const data = value as { elements?: Element[]; remark?: unknown; version?: number; osm3s?: unknown };
  if (!data || data.remark || data.version !== 0.6 || !data.osm3s || !Array.isArray(data.elements)) fail('Overpass returned an incomplete response or error remark.');
  const nodes = new Map<number, Element>(), ways = new Map<number, Element>();
  for (const e of data.elements) {
    if (!e || !Number.isSafeInteger(e.id) || !['node', 'way', 'relation'].includes(e.type)) fail('OSM response contains an invalid element.');
    if (e.type === 'node') nodes.set(e.id, e);
    if (e.type === 'way') ways.set(e.id, e);
  }
  const line = (e: Element): Point[] => {
    const result = e.geometry ? e.geometry.map(point) : e.nodes?.map(id => point(nodes.get(id) ?? {}));
    if (!result || result.length < 2 || (e.nodes && result.length !== e.nodes.length)) fail('OSM response contains incomplete way geometry.');
    return result;
  };
  const features: FeatureCollection['features'] = [];
  for (const e of data.elements) {
    const tags = e.tags ?? {};
    if (typeof tags !== 'object' || Object.values(tags).some(v => typeof v !== 'string')) fail('Invalid OSM tags.');
    const kind = category(tags);
    if (!kind) continue;
    let geometry: FeatureCollection['features'][number]['geometry'];
    if (e.type === 'node') geometry = { type: 'Point', coordinates: point(e) };
    else if (e.type === 'way') {
      const points = line(e);
      const polygon = kind !== 'roads' && kind !== 'boundaries' && tags.natural !== 'coastline' && same(points[0], points.at(-1)!) && points.length >= 4;
      geometry = { type: polygon ? 'Polygon' : 'LineString', coordinates: polygon ? [points] : points };
    } else {
      if (!Array.isArray(e.members) || !e.members.length) fail('OSM relation has no geometry.');
      const members = e.members.filter(m => m.type === 'way');
      if (!members.length) fail('OSM relation has no way geometry.');
      const lines = members.map(m => ({ role: m.role, points: m.geometry ? line({ type: 'way', id: m.ref, geometry: m.geometry }) : line(ways.get(m.ref) ?? { type: 'way', id: m.ref }) }));
      if (tags.type !== 'multipolygon' && (kind === 'boundaries' || kind === 'water' && tags.type === 'waterway')) geometry = { type: 'MultiLineString', coordinates: lines.map(l => l.points) };
      else {
        const outer = rings(lines.filter(l => l.role !== 'inner').map(l => l.points));
        if (!outer.length) fail('OSM relation has no outer polygon.');
        const polygons = outer.map(ring => [ring]);
        for (const hole of rings(lines.filter(l => l.role === 'inner').map(l => l.points))) {
          const i = outer.findIndex(ring => contains(ring, hole[0]));
          if (i < 0) fail('OSM relation has an unmatched inner polygon.');
          polygons[i].push(hole);
        }
        geometry = { type: 'MultiPolygon', coordinates: polygons };
      }
    }
    features.push({ type: 'Feature', geometry, properties: { osmType: e.type, osmId: e.id, category: kind, tags } });
  }
  return { type: 'FeatureCollection', features };
}

export class OsmService {
  constructor(private options: { root?: string } = {}) {}
  async load(name: string, area: Area, region: Region): Promise<FeatureCollection> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 100) throw new EditorError('Invalid area identifier');
    validateBbox(area.bbox);
    if (area.bbox[2] - area.bbox[0] > 0.05 || area.bbox[3] - area.bbox[1] > 0.05) throw new EditorError('OSM inspection is limited to 0.05° in each direction. Select a smaller area.');
    useRegion(area.region, region);
    const generation = generationCoverage(area.bbox);
    try {
      const root = this.options.root ?? rootPath;
      if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
      const data = await loadOsmData(join(root, 'data/raw', name), generation, true);
      const elements = new Map<string, unknown>();
      for (const dataset of Object.values(data)) for (const element of dataset.elements) elements.set(`${element.type}/${element.id}`, element);
      const result = convertOsm({ ...data.osm, elements: [...elements.values()] });
      if (Buffer.byteLength(JSON.stringify(result)) > LIMIT) fail('OSM inspection exceeds 20 MiB. Source data is saved; select a smaller area to inspect.');
      return result;
    } catch (error) {
      if (error instanceof EditorError) throw error;
      fail('OSM loading failed. Incomplete datasets were not replaced; retry loading.');
    }
  }
}

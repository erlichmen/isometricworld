type P2 = [number, number];
export type MapItem = { kind: 'bus-stop' | 'business'; id: string; p: P2; name?: string; shelter?: boolean; angle?: number };
export type BusinessSign = { name: string; p: P2; angle: number; width: number; height: number; z: number };
type Road = { k: string; l?: P2[]; w?: number; y?: number };
type Element = {
  type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
  members?: Array<{ role?: string; geometry?: Array<{ lat: number; lon: number }> }>;
};

export const itemSelectors = (box: string) => `
  nwr["highway"="bus_stop"]${box};
  nwr["public_transport"="platform"]["bus"="yes"]${box};
  nwr["shop"]["name"]${box};
  nwr["office"]["name"]${box};
  nwr["craft"]["name"]${box};
  nwr["amenity"~"^(restaurant|cafe|bar|pub|fast_food|ice_cream|food_court|bank|pharmacy|fuel|car_rental|car_wash|veterinary|dentist|doctors)$"]["name"]${box};
`;

function inside([x, y]: P2, ring: P2[]) {
  let yes = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) yes = !yes;
  }
  return yes;
}

function onSegment(p: P2, a: P2, b: P2) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  if (length < 0.01) return null;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length ** 2));
  const q: P2 = [a[0] + t * dx, a[1] + t * dy];
  return { q, t, length, dx: dx / length, dy: dy / length, distance: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

function nearestRoad(p: P2, roads: Road[]) {
  let best: (NonNullable<ReturnType<typeof onSegment>> & { width: number }) | undefined;
  for (const road of roads) {
    if (!['street', 'lane'].includes(road.k) || road.y || !road.l || !road.w) continue;
    for (let i = 1; i < road.l.length; i++) {
      const hit = onSegment(p, road.l[i - 1], road.l[i]);
      if (hit && hit.distance < 40 && (!best || hit.distance < best.distance)) best = { ...hit, width: road.w };
    }
  }
  return best;
}

/** Project factual POIs only; road-centre stop positions are not passenger waiting locations. */
export function mapItems(elements: Element[], project: (lon: number, lat: number) => P2, roads: Road[]): MapItem[] {
  const items: MapItem[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    const t = el.tags ?? {}, id = `${el.type}/${el.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (['disused', 'abandoned', 'demolished', 'construction', 'proposed'].some(k => t[k] === 'yes')
      || Object.keys(t).some(k => /^(disused|abandoned|demolished|construction|proposed):(shop|office|craft|amenity|highway)$/.test(k))
      || t.location === 'underground' || Number(t.layer) < 0 || t.indoor === 'yes' || t.level && Number(t.level) !== 0) continue;
    const stop = t.highway === 'bus_stop' || t.public_transport === 'platform' && t.bus === 'yes';
    const business = [t.shop, t.office, t.craft].some(v => v && !['no', 'vacant', 'disused', 'abandoned'].includes(v))
      || /^(restaurant|cafe|bar|pub|fast_food|ice_cream|food_court|bank|pharmacy|fuel|car_rental|car_wash|veterinary|dentist|doctors)$/.test(t.amenity ?? '');
    if (!stop && !(business && t.name?.trim())) continue;
    if (stop && t.public_transport === 'stop_position') continue;
    let p: P2;
    if (el.type === 'node' && Number.isFinite(el.lon) && Number.isFinite(el.lat)) p = project(el.lon!, el.lat!);
    else {
      const geometry = el.geometry ?? el.members?.find(m => m.role === 'outer')?.geometry;
      if (!geometry?.length) continue;
      const ring = geometry.map(q => project(q.lon, q.lat));
      if (ring.length > 1 && ring[0][0] === ring.at(-1)![0] && ring[0][1] === ring.at(-1)![1]) ring.pop();
      p = [ring.reduce((v, q) => v + q[0], 0) / ring.length, ring.reduce((v, q) => v + q[1], 0) / ring.length];
      if (ring.length > 2 && !inside(p, ring)) continue; // no invented centroids outside concave polygons
    }
    if (!p.every(Number.isFinite)) continue;
    if (stop) {
      const road = nearestRoad(p, roads);
      if (!road || road.distance < road.width / 2 + 0.4 || road.distance > road.width / 2 + 8) continue;
      const side = road.dx * (p[1] - road.q[1]) - road.dy * (p[0] - road.q[0]);
      items.push({ kind: 'bus-stop', id, p, name: t.name, shelter: t.shelter === 'yes', angle: Math.atan2(road.dy, road.dx) + (side < 0 ? Math.PI : 0) });
    } else items.push({ kind: 'business', id, p, name: t.name.trim() });
  }
  // Prefer the explicitly mapped shelter when stop and platform describe the same waiting place.
  const result: MapItem[] = [];
  for (const item of items.sort((a, b) => Number(!!b.shelter) - Number(!!a.shelter) || a.id.localeCompare(b.id))) {
    if (result.some(other => other.kind === item.kind && (item.kind === 'bus-stop' || other.name === item.name)
      && (item.kind !== 'bus-stop' || Math.cos(other.angle! - item.angle!) > 0)
      && Math.hypot(item.p[0] - other.p[0], item.p[1] - other.p[1]) < (item.kind === 'bus-stop' ? 4 : 1))) continue;
    result.push(item);
  }
  return result;
}

/** Match against the complete building set before tile binning, keeping edge tiles identical. */
export function businessSigns(items: MapItem[], buildings: Array<{ ring: P2[]; h: number }>, roads: Road[]): BusinessSign[] {
  const result: BusinessSign[] = [];
  for (const item of items.filter(i => i.kind === 'business').sort((a, b) => a.id.localeCompare(b.id))) {
    const candidates = buildings.flatMap(building => {
      if (building.h < 3.5 || building.ring.length < 3) return [];
      const edges = building.ring.map((a, i) => onSegment(item.p, a, building.ring[(i + 1) % building.ring.length])).filter(e => e !== null);
      const distance = Math.min(...edges.map(e => e.distance));
      return inside(item.p, building.ring) || distance <= 3 ? [{ building, distance, contains: inside(item.p, building.ring) }] : [];
    }).sort((a, b) => Number(b.contains) - Number(a.contains) || a.distance - b.distance);
    if (!candidates.length || candidates[1] && (candidates[1].contains === candidates[0].contains
      && (candidates[0].contains || candidates[1].distance - candidates[0].distance < 1))) continue;
    const { ring } = candidates[0].building;
    const area = ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0);
    const faces = ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length], hit = onSegment(item.p, a, b);
      if (!hit || hit.length < 3) return [];
      const nx = (area > 0 ? hit.dy : -hit.dy), ny = (area > 0 ? -hit.dx : hit.dx);
      const road = nearestRoad(hit.q, roads);
      if (!road || road.distance > 25 || (road.q[0] - hit.q[0]) * nx + (road.q[1] - hit.q[1]) * ny <= 0.5) return [];
      return [{ a, hit, nx, ny, distance: road.distance }];
    }).sort((a, b) => a.distance - b.distance || a.hit.distance - b.hit.distance);
    if (!faces.length) continue;
    const { a, hit, nx, ny } = faces[0];
    // shortcut: schematic ground-floor fascia, not surveyed sign dimensions or entrance positions.
    const width = Math.min(10, hit.length - 0.8), height = 1.6;
    const along = Math.max(width / 2 + 0.3, Math.min(hit.length - width / 2 - 0.3, hit.t * hit.length));
    const p: P2 = [a[0] + hit.dx * along + nx * 0.08, a[1] + hit.dy * along + ny * 0.08];
    if (result.some(s => Math.hypot(p[0] - s.p[0], p[1] - s.p[1]) < (width + s.width) / 2 + 0.3)) continue;
    // Local +Y points out of the façade; canvas lettering reads correctly from outside.
    result.push({ name: item.name!, p, angle: Math.atan2(-nx, ny), width, height, z: 2.7 });
  }
  return result;
}

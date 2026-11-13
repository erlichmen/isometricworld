type P2 = [number, number];
export type MapItem = { kind: 'bus-stop' | 'business'; id: string; p: P2; name?: string; shelter?: boolean; angle?: number };
export type BusinessSign = { name: string; p: P2; angle: number; width: number; height: number; z: number; roofRing?: P2[] };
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

function nearestRoad(p: P2, roads: Road[], outward?: P2) {
  let best: (NonNullable<ReturnType<typeof onSegment>> & { width: number }) | undefined;
  for (const road of roads) {
    if (!['street', 'lane'].includes(road.k) || road.y || !road.l || !road.w) continue;
    for (let i = 1; i < road.l.length; i++) {
      const hit = onSegment(p, road.l[i - 1], road.l[i]);
      if (hit && (!outward || (hit.q[0] - p[0]) * outward[0] + (hit.q[1] - p[1]) * outward[1] > 0.5) && hit.distance < 40 && (!best || hit.distance < best.distance)) best = { ...hit, width: road.w };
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
      || /^(restaurant|cafe|bar|pub|fast_food|ice_cream|food_court|bank|pharmacy|fuel|car_rental|car_wash|veterinary|dentist|doctors)$/.test(t.amenity ?? '')
      || /^(commercial|industrial|retail|warehouse|office)$/.test(t.building ?? '');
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
export function businessSigns(items: MapItem[], buildings: Array<{ ring: P2[]; h: number }>, roads: Road[], viewDirection?: readonly number[]): BusinessSign[] {
  const result: BusinessSign[] = [];
  const occupied = new Map<object, Array<{ edge: number; along: number; width: number; z: number }>>();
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
      const midpoint: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const road = nearestRoad(midpoint, roads, [nx, ny]);
      if (!road || road.distance > 25) return [];
      const facing = viewDirection ? -(nx * viewDirection[0] + ny * viewDirection[1]) : 1;
      if (facing < 0.15) return [];
      return [{ a, hit, nx, ny, edge: i, facing, distance: road.distance }];
    }).sort((a, b) => b.facing - a.facing || a.distance - b.distance || a.hit.distance - b.hit.distance || a.edge - b.edge);
    const building = candidates[0].building;
    const slots = occupied.get(building) ?? [];
    placement: for (const { a, hit, nx, ny, edge } of faces) {
      // shortcut: illustrative fascia dimensions, not surveyed signboards or entrances.
      const width = Math.min(16, hit.length - 0.8, Math.max(8, [...item.name!].length * 1.25));
      if (width < [...item.name!].length * 0.55) continue;
      const height = Math.min(2.8, building.h - 1.7);
      const low = width / 2 + 0.4, high = hit.length - low;
      for (let z = building.h - 0.3 - height / 2; z - height / 2 >= 0.29; z -= height + 0.4) {
        const used = slots.filter(s => s.edge === edge && Math.abs(s.z - z) < height + 0.39);
        const positions = [low, ...used.map(s => s.along + (s.width + width) / 2 + 0.4)]
          .filter(v => v >= low && v <= high)
          .sort((a, b) => a - b);
        const along = positions.find(v => used.every(s => Math.abs(v - s.along) >= (width + s.width) / 2 + 0.39));
        if (along === undefined) continue;
        const p: P2 = [a[0] + hit.dx * along + nx * 0.08, a[1] + hit.dy * along + ny * 0.08];
        // Local +Y points out of the façade; canvas lettering reads correctly from outside.
        result.push({ name: item.name!, p, angle: Math.atan2(-nx, ny), width, height, z, roofRing: ring });
        slots.push({ edge, along, width, z }); occupied.set(building, slots);
        break placement;
      }
    }
  }
  return result;
}

/** Use the renderer's roof datum; grid-corner maxima conservatively bound terrain under the whole board. */
export function signElevation(sign: BusinessSign, ground: (x: number, y: number) => number,
  grid: { x0: number; y0: number; step: number }): number | null {
  if (!sign.roofRing) return ground(...sign.p) + sign.z; // legacy placements
  const z = Math.max(...sign.roofRing.map(p => ground(...p))) + sign.z;
  const dx = Math.cos(sign.angle) * sign.width / 2, dy = Math.sin(sign.angle) * sign.width / 2;
  const x0 = Math.floor((sign.p[0] - Math.abs(dx) - grid.x0) / grid.step);
  const x1 = Math.ceil((sign.p[0] + Math.abs(dx) - grid.x0) / grid.step);
  const y0 = Math.floor((sign.p[1] - Math.abs(dy) - grid.y0) / grid.step);
  const y1 = Math.ceil((sign.p[1] + Math.abs(dy) - grid.y0) / grid.step);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++)
    if (z - sign.height / 2 < ground(grid.x0 + x * grid.step, grid.y0 + y * grid.step) + 0.29) return null;
  return z;
}

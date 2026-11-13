import { CAMERA, llhToPixel, pixelToLlh, useRegion } from "./camera.ts";

import { AREAS } from "../../shared/src/index.ts";
import type { Area } from "../../shared/src/index.ts";
export { AREAS };
export type { Area };

/** Look up an area and switch the camera to its region: call before any projection. */
export function openArea(name: string): Area {
  const area = AREAS[name];
  if (!area) throw new Error(`unknown area ${name}`);
  useRegion(area.region);
  return area;
}

/** Ground ellipsoid height used for area outlines (geoid ≈ 18 m + low terrain). */
export const GROUND_H = 25;
/** Keep the entire selection inside the fully opaque part of the exported map. */
export const EDGE_FADE_PX = 2560;

type Pt = [number, number];

/** Area outline in global art pixels (the bbox projected at ground level: a slanted quad). */
export function areaPolygon(bbox: [number, number, number, number]): Pt[] {
  const [s, w, n, e] = bbox;
  return [[s, w], [s, e], [n, e], [n, w]].map(([lat, lon]) => llhToPixel(lat, lon, GROUND_H));
}

export function inside([x, y]: Pt, poly: Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Extra render footprint and the geographic source bounds needed to fill it. */
export function generationCoverage(bbox: Area['bbox']) {
  const poly = areaPolygon(bbox);
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const T = CAMERA.tile;
  const x0 = Math.floor((Math.min(...xs) - EDGE_FADE_PX) / T) * T;
  const y0 = Math.floor((Math.min(...ys) - EDGE_FADE_PX) / T) * T;
  const x1 = Math.ceil((Math.max(...xs) + EDGE_FADE_PX) / T) * T;
  const y1 = Math.ceil((Math.max(...ys) + EDGE_FADE_PX) / T) * T;
  const outline: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const polygon = outline.map(([x, y]) => pixelToLlh(x, y, GROUND_H));
  // shortcut: allow structures up to 600 m; increase for cities with taller buildings or steep terrain.
  const sources = [...polygon, ...outline.map(([x, y]) => pixelToLlh(x, y, GROUND_H + 600))];
  const latitudes = sources.map(p => p[0]), longitudes = sources.map(p => p[1]);
  const sourceBbox: Area['bbox'] = [Math.min(bbox[0], ...latitudes), Math.min(bbox[1], ...longitudes), Math.max(bbox[2], ...latitudes), Math.max(bbox[3], ...longitudes)];
  return { outline, polygon, bbox: sourceBbox };
}

/** Full tiles covering the selection and its generation ghost, including all edge tiles. */
export function areaTiles(bbox: Area['bbox']) {
  const { outline } = generationCoverage(bbox);
  const [x0, y0] = outline[0], [x1, y1] = outline[2];
  const out: Array<[number, number]> = [];
  for (let ty = y0 / CAMERA.tile; ty < y1 / CAMERA.tile; ty++)
    for (let tx = x0 / CAMERA.tile; tx < x1 / CAMERA.tile; tx++) out.push([tx, ty]);
  return out;
}

/** Distance (art px) from a point inside a convex outline to its nearest edge; ≤ 0 outside. */
export function insideDistance([x, y]: Pt, poly: Pt[]) {
  if (!inside([x, y], poly)) return 0;
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i], dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    d = Math.min(d, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return d;
}

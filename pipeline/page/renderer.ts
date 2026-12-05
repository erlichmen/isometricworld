/**
 * Headless renderer page: open-data 3D scene through one orthographic camera.
 * Terrain + ground surface (OSM, drawn per tile onto a canvas texture) + buildings, trees and playground equipment.
 * Driven by src/render.ts via Playwright: window.renderTile(tx, ty) -> PNG data.
 */
import * as THREE from "three";
import {gabledRoof} from './building-roof.ts';
import {buildingVariant,validateBuildingStyle,type BuildingAppearance,type BuildingRenderStyle} from '../src/building-style.ts';
import { CAMERA, axes, ecefToEnu, llhToEcef, tileCamera, useRegion } from "../src/camera.ts";
import { drawGround, type Feature } from "./ground.ts";
import { buildPlaygrounds } from './playgrounds.ts';
import { buildBusStops, buildBusinessSigns, disposeSigns } from './map-items.ts';
import type { BusinessSign, MapItem } from '../src/map-items.ts';

const params = new URLSearchParams(location.search);
const areaStyle = window.renderStyle;
if (areaStyle) validateBuildingStyle(areaStyle);
useRegion(params.get("region") ?? "israel-center"); // before any projection below
const SS = Number(params.get("ss") ?? 2); // supersampling
const OUTPUT_SIZE = Number(params.get('size') ?? CAMERA.tile);
if (![1024, 2560].includes(OUTPUT_SIZE) || ![1, 2, 3, 4].includes(SS)) throw new Error('Unsupported render resolution');
const SIZE = OUTPUT_SIZE * SS;
const HEIGHT_SIZE = 256;
/** Ground texture resolution (m per texel); the render samples ~0.125 m across, 0.18 m in depth. */
const GROUND_MPT = Math.min(0.15, CAMERA.tile * CAMERA.mpp / OUTPUT_SIZE);

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
renderer.setPixelRatio(1);
renderer.setSize(SIZE, SIZE);
renderer.setClearColor(0x000000, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();

// ?markers=lat,lon,h;lat,lon,h  -> red 6 m spheres (alignment debugging)
for (const m of (params.get("markers") ?? "").split(";").filter(Boolean)) {
  const [lat, lon, h] = m.split(",").map(Number);
  const s = new THREE.Mesh(new THREE.SphereGeometry(6), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
  s.position.set(...ecefToEnu(llhToEcef(lat, lon, h)));
  scene.add(s);
}

const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 10);

// ---- terrain ---------------------------------------------------------------------------------
const meta: { x0: number; y0: number; nx: number; ny: number; step: number } = await (await fetch("/ground/meta.json")).json();
const terrain = new Float32Array(await (await fetch("/ground/height.bin")).arrayBuffer());
const features: Feature[] = await (await fetch("/ground/features.json")).json();
const fbox = features.map((f) => {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  if (f.j) return [-Infinity, -Infinity, Infinity, Infinity]; // point sets (junctions, zebras): always passed
  for (const ring of f.r ?? [f.l!]) for (const [x, y] of ring) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return [a, b, c, d];
});

/** Ground ENU "up" at (x, y), bilinear on the terrain grid. */
function ground(x: number, y: number): number {
  const fx = Math.min(meta.nx - 1.001, Math.max(0, (x - meta.x0) / meta.step));
  const fy = Math.min(meta.ny - 1.001, Math.max(0, (y - meta.y0) / meta.step));
  const ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy, i = iy * meta.nx + ix;
  return (terrain[i] * (1 - ax) + terrain[i + 1] * ax) * (1 - ay) + (terrain[i + meta.nx] * (1 - ax) + terrain[i + meta.nx + 1] * ax) * ay;
}

const groundTexture = new THREE.CanvasTexture(document.createElement("canvas"));
scene.add(buildPlaygrounds(features, ground));
const itemResponse = await fetch('/ground/items.json');
const items: MapItem[] = itemResponse.ok ? await itemResponse.json() : [];
scene.add(buildBusStops(items, ground));
const signs = new THREE.Group();
scene.add(signs);
const signScene = new THREE.Scene();
const depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });
groundTexture.colorSpace = THREE.SRGBColorSpace;
groundTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
const groundMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ map: groundTexture }));
scene.add(groundMesh);

/** ENU rectangle of ground the tile camera can see (screen rect swept over the terrain's height range). */
function footprint(tx: number, ty: number) {
  const { right: r, up: v, dir: d } = axes();
  const T = CAMERA.tile * CAMERA.mpp, xs: number[] = [], ys: number[] = [];
  for (const sx of [tx * T, (tx + 1) * T]) for (const sy of [ty * T, (ty + 1) * T]) for (const u of [-5, 120]) {
    // p = r*sx - v*sy + d*t with p.z = u
    const t = (u + v[2] * sy) / d[2];
    xs.push(r[0] * sx - v[0] * sy + d[0] * t);
    ys.push(r[1] * sx - v[1] * sy + d[1] * t);
  }
  const m = 15;
  return [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m];
}

function buildGround(tx: number, ty: number, data?: TileObjects) {
  const [x0, y0, x1, y1] = footprint(tx, ty);
  // texture
  const cv = groundTexture.image as HTMLCanvasElement;
  cv.width = Math.ceil((x1 - x0) / GROUND_MPT);
  cv.height = Math.ceil((y1 - y0) / GROUND_MPT);
  const visible = features.filter((_, i) => fbox[i][0] < x1 && fbox[i][2] > x0 && fbox[i][1] < y1 && fbox[i][3] > y0);
  drawGround(cv.getContext("2d")!, visible, [x0, y0, x1, y1], GROUND_MPT, data ?? { b: [], t: [] }, ground);
  groundTexture.needsUpdate = true;
  // terrain mesh: 5 m grid draped on the terrain, UVs into the canvas
  const step = 5, nx = Math.ceil((x1 - x0) / step) + 1, ny = Math.ceil((y1 - y0) / step) + 1;
  const pos = new Float32Array(nx * ny * 3), uv = new Float32Array(nx * ny * 2), idx: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = Math.min(x1, x0 + i * step), y = Math.min(y1, y0 + j * step), k = j * nx + i;
    pos.set([x, y, ground(x, y)], k * 3);
    uv.set([(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)], k * 2);
    if (i && j) idx.push(k - nx - 1, k - nx, k, k - nx - 1, k, k - 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  groundMesh.geometry.dispose();
  groundMesh.geometry = geo;
}

/** Ellipsoid height (cm + 10000, 16 bit in RG) of whatever surface is visible. */
const heightMaterial = new THREE.ShaderMaterial({
  vertexShader: /* glsl */ `
    varying vec3 vEnu;
    void main() {
      #ifdef USE_INSTANCING
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
      #else
        vec4 w = modelMatrix * vec4(position, 1.0);
      #endif
      vEnu = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  depthTest: true,
  depthWrite: true,
  side: THREE.DoubleSide,
  fragmentShader: /* glsl */ `
    varying vec3 vEnu;
    void main() {
      float h = vEnu.z + dot(vEnu.xy, vEnu.xy) / (2.0 * 6371000.0);
      float v = clamp(floor((h + 100.0) * 100.0 + 0.5), 0.0, 65535.0);
      gl_FragColor = vec4(floor(v / 256.0) / 255.0, mod(v, 256.0) / 255.0, 0.0, 1.0);
    }`,
});
const heightTarget = new THREE.WebGLRenderTarget(HEIGHT_SIZE, HEIGHT_SIZE, {
  colorSpace: THREE.NoColorSpace, depthBuffer: true,
  depthTexture: new THREE.DepthTexture(HEIGHT_SIZE, HEIGHT_SIZE, THREE.UnsignedIntType),
});
heightTarget.texture.generateMipmaps = false;

// ---------------------------------------------------------------------------------------------
// Open-data 3D objects.

type P2 = [number, number];
export interface TileObjects {
  b: Array<[P2[], number, number, number | null, BuildingAppearance?]>; // ring, height, style, ground hint (ellipsoid)
  t: Array<[number, number, number, number]>;      // x, y, radius, crown height
  s?: BusinessSign[];
}

/** wall, roof colours per style (see scene.ts): bauhaus, residential, public, tower, shed, modern */
const PALETTE: Array<[number[], number[]]> = [
  [[0.97, 0.96, 0.93], [0.88, 0.87, 0.84]],
  [[0.94, 0.88, 0.76], [0.84, 0.82, 0.78]],
  [[0.88, 0.82, 0.69], [0.76, 0.74, 0.70]],
  [[0.66, 0.75, 0.82], [0.70, 0.72, 0.74]],
  [[0.78, 0.76, 0.72], [0.60, 0.60, 0.60]],
  [[0.86, 0.87, 0.88], [0.80, 0.80, 0.80]],
];
const SUN = new THREE.Vector3(-0.55, -0.35, 0.76).normalize();

const buildingMaterial = new THREE.ShaderMaterial({
  vertexShader: /* glsl */ `
    attribute vec3 color;
    attribute vec2 facade;   // (meters along wall, meters above ground); y = -1000: roof / rooftop object
    attribute vec2 wallSize;
    attribute float finish;
    attribute float entrance; // metres along this wall; negative means no entrance
    varying float vEntrance;
    varying float vFinish;
    attribute float kind;    // style index
    varying vec3 vColor; varying vec3 vNormal; varying vec2 vFacade; varying float vKind;
    varying vec2 vWallSize;
    void main() {
      vFinish = finish; vEntrance = entrance;
      vColor = color; vNormal = normal; vFacade = facade; vKind = kind;
      vWallSize = wallSize;
      gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 sun;
    varying float vEntrance;
    varying float vFinish;
    varying vec3 vColor; varying vec3 vNormal; varying vec2 vFacade; varying float vKind;
    varying vec2 vWallSize;
    const vec3 GLASS = vec3(0.25, 0.36, 0.40);
    float rectangle(vec2 p, vec2 lo, vec2 hi, vec2 aa) {
      aa = max(aa, vec2(0.001));
      vec2 edges = smoothstep(lo - aa, lo + aa, p) * (1.0 - smoothstep(hi - aa, hi + aa, p));
      return edges.x * edges.y;
    }
    void main() {
      vec3 n = normalize(vNormal);
      float light = 0.72 + 0.28 * max(dot(n, sun), 0.0);
      vec3 c = vColor;
      // Derivatives inside window branches are undefined at façade edges.
      vec2 facadeAA = fwidth(vFacade);
      if (vFacade.y > -100.0) {
        if (vFinish > 0.5) {
          vec2 scale = vFinish < 1.5 ? vec2(0.95, 0.42) : vec2(0.28, 0.11);
          vec2 uv = vFacade / scale;
          uv.x += mod(floor(uv.y), 2.0) * 0.5;
          vec2 p = fract(uv), aa = facadeAA / scale;
          vec2 inset = smoothstep(vec2(0.025) - aa, vec2(0.05) + aa, min(p, 1.0 - p));
          float detail = 1.0 - smoothstep(0.35, 1.0, max(aa.x, aa.y));
          c *= mix(1.0, 0.87 + 0.13 * inset.x * inset.y, detail);
        }
        int k = int(vKind + 0.5);
        float floors = k == 6 ? (vWallSize.y >= 5.2 ? 2.0 : 1.0) : max(1.0, floor(vWallSize.y / 3.2 + 0.5));
        float floorHeight = vWallSize.y / floors;
        float bayWidth = k == 6 ? 6.0 : k == 0 ? 7.0 : k == 2 ? 4.5 : k == 3 ? 1.6 : k == 5 ? 4.0 : 3.0;
        vec2 grid = vec2(vFacade.x / vWallSize.x * max(1.0, floor(vWallSize.x / bayWidth)), vFacade.y / floorHeight);
        vec2 p = fract(grid);
        vec2 aa = facadeAA * vec2(max(1.0, floor(vWallSize.x / bayWidth)) / vWallSize.x, 1.0 / floorHeight);
        vec2 lo = vec2(0.23, 0.30), hi = vec2(0.77, 0.80);
        if (k == 0) { lo = vec2(0.08, 0.43); hi = vec2(0.92, 0.78); }
        if (k == 2) { lo = vec2(0.36, 0.23); hi = vec2(0.64, 0.85); }
        if (k == 3) { lo = vec2(0.06, 0.12); hi = vec2(0.94, 0.94); }
        if (k == 5) { lo = vec2(0.14, 0.22); hi = vec2(0.86, 0.85); }
        if (k == 6) {
          // House openings stay human-sized even on a long wall.
          float bay = vWallSize.x / max(1.0, floor(vWallSize.x / bayWidth));
          lo = vec2(0.5 - 0.8 / bay, 0.9 / floorHeight);
          hi = vec2(0.5 + 0.8 / bay, 2.45 / floorHeight);
        }
        float floorLine = 1.0 - smoothstep(0.025, 0.065, p.y);
        if (k == 0 || k == 1 || k == 5) c *= 1.0 - 0.07 * floorLine;
        bool doorBay = k == 6 && vEntrance >= 0.0 && floor(grid.y) == 0.0
          && floor(grid.x) == floor(vEntrance / vWallSize.x * max(1.0, floor(vWallSize.x / bayWidth)));
        if (!doorBay && k != 4 && vWallSize.x > (k == 6 ? 2.4 : 1.5) && vWallSize.y > 2.4 && vFacade.y > 0.0 && vFacade.y < vWallSize.y - 0.45) {
          float frame = rectangle(p, lo - vec2(0.045, 0.035), hi + vec2(0.045, 0.035), aa);
          float window = rectangle(p, lo, hi, aa);
          float pane = 0.5 + 0.5 * sin(dot(floor(grid), vec2(1.7, 2.3)) + dot(vColor, vec3(4.1, 7.3, 2.9)));
          vec3 glass = GLASS * (0.82 + pane * 0.35);
          glass = mix(glass * 0.65, glass * 1.2, smoothstep(lo.y, hi.y, p.y));
          c = mix(c, vColor * 1.04, frame);
          c = mix(c, glass, window);
          // Dark lintel and jamb give the opening depth; a pale sill catches the sun.
          float recess = rectangle(p, lo, vec2(hi.x, lo.y + 0.06), aa);
          recess = max(recess, rectangle(p, lo, vec2(lo.x + 0.035, hi.y), aa));
          c = mix(c, glass * 0.5, recess);
          float sillShadow = rectangle(p, vec2(lo.x - 0.05, lo.y - 0.10), vec2(hi.x + 0.05, lo.y - 0.04), aa);
          c *= 1.0 - 0.18 * sillShadow;
          float sill = rectangle(p, vec2(lo.x - 0.05, lo.y - 0.04), vec2(hi.x + 0.05, lo.y), aa);
          c = mix(c, vColor * 1.06, sill);
          if (k != 3) {
            float mullion = rectangle(p, vec2(0.49, lo.y), vec2(0.51, hi.y), aa);
            c = mix(c, vColor * 0.9, mullion);
          }
        }
        if (k == 6 && vEntrance >= 0.0) {
          vec2 d = vec2(vFacade.x - vEntrance, vFacade.y);
          float trim = rectangle(d, vec2(-0.80, 0.0), vec2(0.80, 2.75), facadeAA);
          float door = rectangle(d, vec2(-0.70, 0.0), vec2(0.70, 2.6), facadeAA);
          c = mix(c, vColor * 1.08, trim);
          c = mix(c, vec3(0.27, 0.17, 0.105), door);
          float panel = rectangle(d, vec2(-0.55, 0.3), vec2(0.55, 2.35), facadeAA);
          c = mix(c, vec3(0.33, 0.22, 0.14), panel);
          float handle = rectangle(d, vec2(0.47, 1.15), vec2(0.59, 1.29), facadeAA);
          c = mix(c, vec3(0.74, 0.69, 0.55), handle);
        }
        float corner = min(vFacade.x, vWallSize.x - vFacade.x);
        c *= 0.91 + 0.09 * smoothstep(0.0, 0.65, corner);
        c *= 0.86 + 0.14 * smoothstep(0.0, 1.3, vFacade.y);
        if (vWallSize.y - vFacade.y < 0.25) c = vColor * 1.03;
      }
      if (vFacade.y < -100.0 && vFinish > 0.5) {
        vec2 scale = vFinish < 1.5 ? vec2(0.32, 0.48) : vec2(0.8, 1.0);
        vec2 uv = vec2(vFacade.x, vFacade.y + 1000.0) / scale;
        if (vFinish < 1.5) uv.x += mod(floor(uv.y), 2.0) * 0.5;
        vec2 p = fract(uv), aa = facadeAA / scale;
        vec2 inset = smoothstep(vec2(0.025) - aa, vec2(0.06) + aa, min(p, 1.0 - p));
        float detail = 1.0 - smoothstep(0.35, 1.0, max(aa.x, aa.y));
        float surfaceShade = vFinish < 1.5 ? 0.84 + 0.16 * inset.x * inset.y : 0.92 + 0.08 * inset.x;
        c *= mix(1.0, surfaceShade, detail);
      }
      gl_FragColor = vec4(c * light, 1.0);
    }`,
  uniforms: { sun: { value: SUN } },
});

/**
 * Tree species of Tel Aviv streets and parks, as placeholder colours and shapes the paint step turns
 * into real trees (style/trees.png). Weights are rough shares; palms only replace small crowns.
 * [name, weight, crown colour, crown scale xy, crown scale z, palm?]
 */
const SPECIES: Array<[string, number, number[], number, number, boolean]> = [
  ["ficus", 22, [0.16, 0.36, 0.14], 1, 0.85, false],
  ["tipuana", 13, [0.42, 0.62, 0.22], 1.05, 0.7, false],
  ["jacaranda", 9, [0.62, 0.5, 0.85], 1, 0.7, false],
  ["poinciana", 7, [0.88, 0.32, 0.16], 1.15, 0.45, false],
  ["olive", 10, [0.6, 0.66, 0.55], 0.8, 0.75, false],
  ["pine", 8, [0.12, 0.3, 0.26], 0.95, 1.1, false],
  ["eucalyptus", 6, [0.38, 0.52, 0.46], 0.85, 1.25, false],
  ["date palm", 14, [0.55, 0.62, 0.2], 0, 0, true],
  ["fan palm", 11, [0.32, 0.5, 0.2], 0, 0, true],
];
const SPECIES_TOTAL = SPECIES.reduce((t, s) => t + s[1], 0);
const rand = (x: number, y: number) => Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
/** Mostly one species per ~40 m patch (streets are planted in runs), every 4th tree a random one. */
function species(x: number, y: number, r: number) {
  const own = rand(x, y) < 0.25;
  let h = (own ? rand(y, x) : rand(Math.floor(x / 40), Math.floor(y / 40))) * SPECIES_TOTAL;
  for (const s of SPECIES) if ((h -= s[1]) < 0) return s[5] && r > 4.5 ? SPECIES[0] : s; // no palm for a big canopy
  return SPECIES[0];
}

const treeMaterial = new THREE.ShaderMaterial({
  vertexShader: /* glsl */ `
    varying vec3 vNormal; varying float vShade; varying vec3 vColor;
    void main() {
      vNormal = normalize(mat3(instanceMatrix) * normal);
      vShade = fract(sin(dot(instanceMatrix[3].xy, vec2(12.9898, 78.233))) * 43758.5453);
      vColor = instanceColor;
      gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 sun;
    varying vec3 vNormal; varying float vShade; varying vec3 vColor;
    void main() {
      float light = 0.55 + 0.45 * max(dot(normalize(vNormal), sun), 0.0);
      vec3 c = vColor * (0.9 + 0.2 * vShade);
      gl_FragColor = vec4(c * light, 1.0);
    }`,
  uniforms: { sun: { value: SUN } },
});

const objects = new THREE.Group();
scene.add(objects);
function pointInRing(x: number, y: number, ring: P2[]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function buildObjects(data: TileObjects) {
  objects.children.forEach((o: any) => o.geometry?.dispose());
  objects.clear();
  const pos: number[] = [], nor: number[] = [], col: number[] = [], fac: number[] = [], tow: number[] = [], sizes: number[] = [], finishes: number[] = [], entrances: number[] = [];
  /** axis-aligned box on a roof (rooftop clutter), no facade pattern */
  const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number[]) => {
    const X = [x - sx / 2, x + sx / 2], Y = [y - sy / 2, y + sy / 2], Z = [z, z + sz];
    const faces: Array<[number[][], number[]]> = [
      [[[X[0], Y[0], Z[1]], [X[1], Y[0], Z[1]], [X[1], Y[1], Z[1]], [X[0], Y[1], Z[1]]], [0, 0, 1]],
      [[[X[0], Y[0], Z[0]], [X[1], Y[0], Z[0]], [X[1], Y[0], Z[1]], [X[0], Y[0], Z[1]]], [0, -1, 0]],
      [[[X[1], Y[0], Z[0]], [X[1], Y[1], Z[0]], [X[1], Y[1], Z[1]], [X[1], Y[0], Z[1]]], [1, 0, 0]],
      [[[X[1], Y[1], Z[0]], [X[0], Y[1], Z[0]], [X[0], Y[1], Z[1]], [X[1], Y[1], Z[1]]], [0, 1, 0]],
      [[[X[0], Y[1], Z[0]], [X[0], Y[0], Z[0]], [X[0], Y[0], Z[1]], [X[0], Y[1], Z[1]]], [-1, 0, 0]],
    ];
    for (const [q, nn] of faces) for (const v of [0, 1, 2, 0, 2, 3]) {
      pos.push(...q[v]); nor.push(...nn); col.push(...c); fac.push(0, -1000); tow.push(0); sizes.push(0, 0); finishes.push(0); entrances.push(-1);
    }
  };
  const rnd = (seed: number) => () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0) >>> 0) / 2 ** 32;
  const view = tileCamera(0, 0).dir;
  data.b.forEach(([ring, h, originalStyle, , appearance]) => {
    const gs = ring.map(([x, y]) => ground(x, y));
    const base = Math.max(...gs), top = base + h, g = Math.min(...gs) - 1;
    const area = Math.abs(THREE.ShapeUtils.area(ring.map(p => new THREE.Vector2(...p))));
    const seed = rand(Math.min(...ring.map(p => p[0])), Math.min(...ring.map(p => p[1])));
    const variant = buildingVariant(areaStyle, area, h, originalStyle, seed, appearance);
    const style = variant ? {residential:6,modern:5,ribbon:0}[variant.facade] : originalStyle;
    const rgb = (hex: string) => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255);
    const [defaultWall, defaultRoof] = PALETTE[style === 6 ? 1 : style] ?? PALETTE[0];
    const wallColor = appearance?.wallColor ?? variant?.wallColor, roofColor = appearance?.roofColor ?? variant?.roofColor;
    const shade = seed - 0.5;
    const wall = (wallColor ? rgb(wallColor) : defaultWall).map((v,i) => v*(1+shade*0.10)*(i===2?0.97:1));
    const roof = (roofColor ? rgb(roofColor) : defaultRoof).map(v => v*(0.95+shade*0.08));
    const wallFinish = {plaster:0,stone:1,brick:2}[appearance?.wallMaterial ?? variant?.wallMaterial ?? 'plaster'];
    const roofFinish = {plain:0,tiles:1,metal:2}[appearance?.roofMaterial ?? variant?.roofMaterial ?? 'plain'];
    const roofShape = appearance?.roofShape ?? variant?.roofShape;
    const plan = roofShape==='gabled' && h>=3 ? gabledRoof(ring,0,1) : undefined;
    const pitched = plan && plan.span>=2 ? plan : undefined;
    const rise = pitched ? Math.min(pitched.span/2*Math.tan((variant?.roofPitchDeg??30)*Math.PI/180),h*0.35,5) : 0;
    const deck = pitched ? top-rise : style===4 ? top : top-Math.min(0.45,h*0.05);
    const lift = ([x,y,z]:number[]) => [x,y,deck+z*rise];
    const wallEdges = pitched ? pitched.edges.map(edge => edge.map(lift)) : ring.map((p,i) => [[...p,top],[...ring[(i+1)%ring.length],top]]);
    // shortcut: choose one visible wall for the entrance; use surveyed entrance nodes when carried by the scene.
    let entranceWall = -1, bestEntrance = 0;
    if (style === 6) wallEdges.forEach(([a,b], i) => {
      const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
      const score=length>=2.8 ? -(dy*view[0]-dx*view[1]) : 0;
      if(score>bestEntrance){bestEntrance=score;entranceWall=i;}
    });
    for (const [edgeIndex,[a,b]] of wallEdges.entries()) {
      const [ax,ay,az]=a,[bx,by,bz]=b,L=Math.hypot(bx-ax,by-ay);
      if(L<0.05)continue;
      const nx=(by-ay)/L,ny=-(bx-ax)/L;
      const facadeHeight=pitched?deck-base:h;
      const bays=Math.max(1,Math.floor(L/6));
      const entrance=edgeIndex===entranceWall && facadeHeight>=2.6 ? (Math.floor(bays/2)+0.5)*L/bays : -1;
      const quad=[[ax,ay,g,0,g-base],[bx,by,g,L,g-base],[bx,by,bz,L,bz-base],[ax,ay,az,0,az-base]];
      for(const q of [0,1,2,0,2,3]){
        pos.push(...quad[q].slice(0,3));nor.push(nx,ny,0);col.push(...wall);
        fac.push(quad[q][3],quad[q][4]);tow.push(style);sizes.push(L,facadeHeight);finishes.push(wallFinish);entrances.push(entrance);
      }
      if(!pitched && deck<top){
        const inner=[[ax,ay,deck],[bx,by,deck],[bx,by,top],[ax,ay,top]];
        for(const q of [2,1,0,3,2,0]){
          pos.push(...inner[q]);nor.push(-nx,-ny,0);col.push(...roof.map(v=>v*0.78));
          fac.push(0,-1000);tow.push(0);sizes.push(0,0);finishes.push(0); entrances.push(-1);
        }
      }
    }
    const flatTriangles = () => THREE.ShapeUtils.triangulateShape(ring.map(p=>new THREE.Vector2(...p)),[]).map(indices=>indices.map(i=>[...ring[i],deck]));
    const triangles = pitched ? pitched.triangles.map(tri=>tri.map(lift)) : flatTriangles();
    for(const tri of triangles){
      const normal = pitched ? new THREE.Vector3().crossVectors(new THREE.Vector3(...tri[1]).sub(new THREE.Vector3(...tri[0])),new THREE.Vector3(...tri[2]).sub(new THREE.Vector3(...tri[0]))).normalize() : new THREE.Vector3(0,0,1);
      for(const vertex of tri){
        pos.push(...vertex);nor.push(normal.x,normal.y,normal.z);col.push(...roof);
        const uv = roofFinish ? pitched ? pitched.uv([vertex[0],vertex[1]]) : [vertex[0]-ring[0][0],vertex[1]-ring[0][1]] : [0,0];
        fac.push(uv[0],-1000+uv[1]);tow.push(0);sizes.push(0,0);finishes.push(roofFinish);entrances.push(-1);
      }
    }
    // rooftop clutter on flat residential roofs: solar water heaters (panel + tank), AC units
    if (!pitched && !variant && style !== 3 && style !== 4 && h > 6) {
      const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const area = Math.abs(THREE.ShapeUtils.area(ring.map(([x, y]) => new THREE.Vector2(x, y))));
      const r = rnd(Math.round(x0 * 31 + y0 * 17));
      const n = Math.min(10, Math.floor(area / 70));
      for (let k = 0, tries = 0; k < n && tries < n * 6; tries++) {
        const px = x0 + 1.5 + r() * (x1 - x0 - 3), py = y0 + 1.5 + r() * (y1 - y0 - 3);
        if (!pointInRing(px, py, ring)) continue;
        k++;
        const kind = r();
        if (kind < 0.55) {        // solar water heater: dark panel + white tank
          box(px, py, deck, 2.0, 1.1, 0.35, [0.16, 0.22, 0.38]);
          box(px, py + 0.9, deck, 1.6, 0.6, 0.7, [0.93, 0.93, 0.92]);
        } else if (kind < 0.85) { // AC unit
          box(px, py, deck, 0.9, 0.7, 0.6, [0.74, 0.75, 0.76]);
        } else {                  // stair / lift housing
          box(px, py, deck, 2.6, 2.6, 2.6, roof.map((v) => v * 0.95));
        }
      }
    }
  });
  if (pos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute("facade", new THREE.Float32BufferAttribute(fac, 2));
    geo.setAttribute("kind", new THREE.Float32BufferAttribute(tow, 1));
    geo.setAttribute("wallSize", new THREE.Float32BufferAttribute(sizes, 2));
    geo.setAttribute("finish", new THREE.Float32BufferAttribute(finishes, 1));
    geo.setAttribute("entrance", new THREE.Float32BufferAttribute(entrances, 1));
    objects.add(new THREE.Mesh(geo, buildingMaterial));
  }
  if (data.t.length) {
    const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 2), treeMaterial, data.t.length);
    const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6).rotateX(Math.PI / 2).translate(0, 0, 0.5), treeMaterial, data.t.length);
    const m = new THREE.Matrix4(), c = new THREE.Color(), bark = new THREE.Color(0.45, 0.36, 0.28);
    data.t.forEach(([x, y, r, ch], i) => {
      const g = ground(x, y), [name, , col, sxy, sz, palm] = species(x, y, r);
      if (palm) {
        // small star crown high on a thin trunk
        const top = g + Math.max(ch, 8) + (name === "fan palm" ? 6 : 0); // Washingtonias tower over the rest
        m.makeScale(2.6, 2.6, 0.9).setPosition(x, y, top);
        crowns.setMatrixAt(i, m);
        m.makeScale(0.4, 0.4, top - g).setPosition(x, y, g);
        trunks.setMatrixAt(i, m);
      } else {
        m.makeScale(r * sxy, r * sxy, r * sz).setPosition(x, y, g + ch);
        crowns.setMatrixAt(i, m);
        m.makeScale(0, 0, 0);
        trunks.setMatrixAt(i, m);
      }
      crowns.setColorAt(i, c.setRGB(col[0], col[1], col[2]));
      trunks.setColorAt(i, bark);
    });
    objects.add(crowns, trunks);
  }
}

function placeCamera(tx: number, ty: number) {
  const c = tileCamera(tx, ty);
  camera.left = -c.half; camera.right = c.half;
  camera.top = c.half; camera.bottom = -c.half;
  camera.near = c.near; camera.far = c.far;
  camera.position.set(...c.pos);
  camera.up.set(...c.up);
  camera.lookAt(c.pos[0] + c.dir[0], c.pos[1] + c.dir[1], c.pos[2] + c.dir[2]);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

async function capturePng() {
  return window.__capturePng ? window.__capturePng(renderer.getContext(), SIZE) : renderer.domElement.toDataURL('image/png');
}

async function renderTile(tx: number, ty: number, data?: TileObjects) {
  placeCamera(tx, ty);
  buildObjects(data ?? { b: [], t: [] });
  disposeSigns(signs);
  const builtSigns = buildBusinessSigns(data?.s ?? [], ground, meta);
  while (builtSigns.children.length) signs.add(builtSigns.children[0]);
  buildGround(tx, ty, data);
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
  const color = await capturePng();

  scene.overrideMaterial = heightMaterial;
  renderer.setRenderTarget(heightTarget);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, true);
  renderer.render(scene, camera);
  renderer.setClearColor(0x000000, 1);
  const buf = new Uint8Array(HEIGHT_SIZE * HEIGHT_SIZE * 4);
  renderer.readRenderTargetPixels(heightTarget, 0, 0, HEIGHT_SIZE, HEIGHT_SIZE, buf);
  renderer.setRenderTarget(null);
  scene.overrideMaterial = null;
  // Keep normal depth occlusion but leave everything except the exact signboards transparent.
  scene.remove(signs);
  scene.overrideMaterial = depthOnly;
  renderer.setClearColor(0x000000, 0);
  renderer.render(scene, camera);
  scene.overrideMaterial = null;
  signScene.add(signs);
  renderer.autoClear = false;
  renderer.render(signScene, camera);
  renderer.autoClear = true;
  const lettering = await capturePng();
  scene.add(signs);
  renderer.setClearColor(0x000000, 1);
  return { color, height: bufToB64(buf), signs: lettering };
}

function bufToB64(buf: Uint8Array) {
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

declare global {
  interface Window {
    renderStyle?: BuildingRenderStyle;
    __capturePng?: (context: WebGLRenderingContext | WebGL2RenderingContext, size: number) => Promise<string>;
    renderTile: typeof renderTile;
    ready: boolean;
  }
}
window.renderTile = renderTile;
window.ready = true;


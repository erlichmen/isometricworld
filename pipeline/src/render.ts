/**
 * Render the open-data scene (terrain + OSM ground + extruded buildings + trees) through the
 * global orthographic camera. Run `fetch`, `ground` and `scene` for the area first.
 *
 *   npm run render -- tlv-core            # all tiles of an area
 *   npm run render -- tlv-core --only 0,5 # a single tile
 *   npm run render -- tlv-core -j 4       # parallel browser pages
 *
 * Output: data/derived/<area>/render/<tx>_<ty>.png  (1024² colour)
 *         data/derived/<area>/height/<tx>_<ty>.png  (256², ellipsoid height cm+10000 in R<<8|G)
 *         data/derived/<area>/manifest.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as esbuild from "esbuild";
import { chromium, type Page } from "playwright-core";
import sharp from "sharp";
import { areaTiles, generationCoverage, openArea } from "./areas.ts";
import { CAMERA, camera, llhToPixel } from "./camera.ts";
import { CHROME, CHROME_ARGS, DERIVED, PIPELINE, readJson, writeAtomic } from "./paths.ts";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    j: { type: "string", default: "3" },
    only: { type: "string" },
    force: { type: "boolean", default: false },
    detail: { type: "boolean", default: false },
    ss: { type: "string", default: "2" },
    markers: { type: "string", default: "" },
  },
});
const areaName = positionals[0] ?? "rothschild";
const area = openArea(areaName);

export const ATTRIBUTIONS = [
  "© OpenStreetMap contributors (ODbL)",
  "Tel Aviv-Yafo Municipality open data",
  "Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA",
];

const T = CAMERA.tile;
const detailSize = 2560; // same 256 m footprint at 10 cm/pixel; painter inputs stay 1024 px
const size = args.detail ? detailSize : T;
if (![1, 2, 3, 4].includes(Number(args.ss))) throw new Error('--ss must be 1, 2, 3 or 4');
if (!Number.isInteger(Number(args.j)) || Number(args.j) < 1 || Number(args.j) > 16) throw new Error('-j must be an integer from 1 to 16');




async function buildPage() {
  const dist = join(PIPELINE, "page", "dist");
  mkdirSync(dist, { recursive: true });
  await esbuild.build({
    entryPoints: [join(PIPELINE, "page", "renderer.ts")],
    bundle: true, format: "esm", target: "es2022", outfile: join(dist, "renderer.js"), logLevel: "warning",
  });
  writeFileSync(join(dist, "index.html"),
    `<!doctype html><html><body style="margin:0;background:#000"><script type="module" src="/renderer.js"></script></body></html>`);
  return dist;
}

async function openPage(browser: Awaited<ReturnType<typeof chromium.launch>>, dist: string) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
  const page = await ctx.newPage();
  const groundDir = join(DERIVED, areaName, "ground");
  await page.route("http://iso.local/**", (route) => {
    const p = new URL(route.request().url()).pathname;
    const file = p.startsWith("/ground/") ? join(groundDir, p.slice(8)) : join(dist, p === "/" ? "index.html" : p.slice(1));
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".json") ? "application/json" : file.endsWith(".bin") ? "application/octet-stream" : "text/html";
    if (!existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ body: readFileSync(file), contentType: type });
  });
  page.on("pageerror", (e) => console.error("  [page]", e.message));
  await page.goto(`http://iso.local/?region=${area.region}&ss=${args.ss}&size=${size}&markers=${encodeURIComponent(args.markers!)}`);
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30_000 });
  return page;
}

async function renderOne(page: Page, tx: number, ty: number, outDir: string) {
  const t0 = Date.now();
  const binFile = join(outDir, "scene", `${tx}_${ty}.json`);
  const objects = existsSync(binFile) ? JSON.parse(readFileSync(binFile, "utf8")) : undefined;
  const r = await page.evaluate(([x, y, o]) => window.renderTile(x, y, o), [tx, ty, objects] as const);
  const color = Buffer.from(r.color.split(",")[1], "base64");
  const signs = Buffer.from(r.signs.split(',')[1], 'base64');
  if (args.detail) await writeAtomic(sharp(color).resize(size, size, { kernel: 'lanczos3' }).png({ compressionLevel: 6 }), join(outDir, 'render-detail', `${tx}_${ty}.png`));
  if (args.detail) await writeAtomic(sharp(signs).resize(size, size).png(), join(outDir, 'signs-detail', `${tx}_${ty}.png`));
  await writeAtomic(sharp(signs).resize(T, T).png(), join(outDir, 'signs', `${tx}_${ty}.png`));
  await writeAtomic(sharp(color).resize(T, T, { kernel: "lanczos3" }).png({ compressionLevel: 6 }), join(outDir, "render", `${tx}_${ty}.png`));
  // GL rows are bottom-up; flip so row 0 is the top of the tile.
  await writeAtomic(sharp(Buffer.from(r.height, "base64"), { raw: { width: 256, height: 256, channels: 4 } }).flip().png(), join(outDir, "height", `${tx}_${ty}.png`));
  console.log(`  ${tx}_${ty}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

async function main() {
  const outDir = join(DERIVED, areaName);
  const generation = generationCoverage(area.bbox);
  for (const [file, stage] of [['ground/meta.json', 'ground'], ['scene/coverage.json', 'scene']]) {
    const path = join(outDir, file);
    const recorded = existsSync(path) ? readJson(path) : null;
    if (JSON.stringify(stage === 'ground' ? recorded?.generation : recorded) !== JSON.stringify(generation)) throw new Error(`run: npm run ${stage} -- ${areaName} (generation surroundings changed)`);
  }
  const manifestPath = join(outDir, "manifest.json");
  const coverageChanged = !existsSync(manifestPath) || JSON.stringify(readJson(manifestPath).generation) !== JSON.stringify(generation);
  if (args.only && coverageChanged) throw new Error('Run a full render first to add generation surroundings before rendering individual tiles.');
  for (const d of ["render", "height", 'signs', ...(args.detail ? ['render-detail', 'signs-detail'] : [])]) mkdirSync(join(outDir, d), { recursive: true });
  let tiles = areaTiles(area.bbox);
  const all = tiles;
  if (args.only) tiles = [args.only.split(",").map(Number) as [number, number]];
  const todo = tiles.filter(([x, y]) => coverageChanged || args.force || !existsSync(join(outDir, "render", `${x}_${y}.png`)) || !existsSync(join(outDir, 'signs', `${x}_${y}.png`)) || args.detail && (!existsSync(join(outDir, 'render-detail', `${x}_${y}.png`)) || !existsSync(join(outDir, 'signs-detail', `${x}_${y}.png`))));
  console.log(`${areaName}: ${all.length} tiles, ${todo.length} to render (${size} px; ${(T * CAMERA.mpp / size * 100).toFixed(0)} cm/pixel)`);

  if (!existsSync(join(outDir, "ground", "meta.json"))) throw new Error(`run: npm run ground -- ${areaName}`);

  if (todo.length) {
    const dist = await buildPage();
    const browser = await chromium.launch({
      executablePath: CHROME, headless: true,
      args: [...CHROME_ARGS, "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
    });
    const jobs = Math.min(Number(args.j), todo.length);
    // contiguous row-major chunks keep each page's tile cache warm
    const chunk = Math.ceil(todo.length / jobs);
    const failures: string[] = [];
    try {
      await Promise.all(Array.from({ length: jobs }, async (_, w) => {
        const mine = todo.slice(w * chunk, (w + 1) * chunk);
        const page = await openPage(browser, dist);
        for (const [x, y] of mine) {
          try {
            await renderOne(page, x, y, outDir);
          } catch (e) {
            failures.push(`${x}_${y}`);
            console.error(`  ${x}_${y}: FAILED ${(e as Error).message}`);
          }
        }
        await page.context().close();
      }));
    } finally { await browser.close(); }
    if (failures.length) throw new Error(`Rendering failed for ${failures.length} tiles: ${failures.join(', ')}`);
  }

  writeFileSync(manifestPath, JSON.stringify({
    area: areaName, title: area.title, bbox: area.bbox, camera: camera(), generation,
    tiles: all.map(([x, y]) => ({ x, y })), attributions: ATTRIBUTIONS,
    ...(args.detail && all.every(([x, y]) => existsSync(join(outDir, 'render-detail', `${x}_${y}.png`))) ? { detail: { tileSize: detailSize, mpp: 0.1 } } : {}),
  }, null, 2));
}

await main();

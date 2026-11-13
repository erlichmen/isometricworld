/** Isolated cached-data review; writes only ignored lettering-tests output. */
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { axes, ecefToEnu, llhToEcef, useRegion, enuToPixel } from '../src/camera.ts';
import { mapItems, businessSigns } from '../src/map-items.ts';
import { withPaintedSigns } from '../src/paint-signs.ts';
import { CHROME, CHROME_ARGS, PIPELINE, ROOT } from '../src/paths.ts';

const out = join(ROOT, 'data/editor/lettering-tests');
mkdirSync(out, { recursive: true });
const dir = join(ROOT, 'data/derived/kohav-yair'), raw = join(ROOT, 'data/raw/kohav-yair');
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
useRegion('israel-center');
const buildings = new Map<string, { ring: [number, number][]; h: number }>();
for (const f of readdirSync(join(dir, 'scene')).filter(f => /^-?\d+_-?\d+\.json$/.test(f)))
  for (const [ring, h] of json(join(dir, 'scene', f)).b) buildings.set(JSON.stringify(ring), { ring, h });
const features = json(join(dir, 'ground/features.json'));
const items = mapItems([...json(join(raw, 'items.json')).elements, ...json(join(raw, 'osm.json')).elements],
  (lon, lat) => ecefToEnu(llhToEcef(lat, lon, 0)).slice(0, 2) as [number, number], features);
const signs = businessSigns(items, [...buildings.values()], features, axes().dir);
const data = json(join(dir, 'scene/93_-23.json'));
data.s = signs.filter(s => { const [x,y] = enuToPixel([...s.p, 60 + s.z]); return x > 93*1024-200 && x < 94*1024+200 && y > -23*1024-250 && y < -22*1024+250; });
writeFileSync(join(out, 'placements.json'), JSON.stringify(data.s, null, 2));
const bundle = await build({ entryPoints: [join(PIPELINE, 'page/renderer.ts')], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: [...CHROME_ARGS, '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'iso.local') return route.abort();
    if (url.pathname === '/renderer.js') return route.fulfill({ body: bundle.outputFiles[0].text, contentType: 'text/javascript' });
    if (url.pathname.startsWith('/ground/')) {
      const file = join(dir, url.pathname.slice(1));
      if (!existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ body: readFileSync(file), contentType: file.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
    }
    return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/renderer.js"></script>' });
  });
  await page.goto('http://iso.local/?region=israel-center&ss=2&size=1024');
  await page.waitForFunction(() => window.ready);
  const result = await page.evaluate(data => window.renderTile(93, -23, data), data);
  await sharp(Buffer.from(result.signs.split(',')[1], 'base64')).resize(1024, 1024).toFile(join(out, 'signs.png'));
  await sharp(Buffer.from(result.color.split(',')[1], 'base64')).resize(1024, 1024).toFile(join(out, 'raw.png'));
  const visibility = [];
  for (const sign of data.s) {
    const r = await page.evaluate(data => window.renderTile(93, -23, data), { ...data, s: [sign] });
    const { data: pixels, info } = await sharp(Buffer.from(r.signs.split(',')[1], 'base64')).resize(1024, 1024).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let alpha = 0, opaque = 0;
    for (let i=3; i<pixels.length; i+=info.channels) { if(pixels[i]) alpha++; if(pixels[i]===255) opaque++; }
    visibility.push({ name: sign.name, alpha, opaque });
  }
  const source = join(ROOT, 'data/editor/jobs/70a96a16-74a0-488a-aa51-00b6e201ed50/preview-source/painted/07abc4da0c2976fe5ed4baf1.png');
  await sharp(source).toFile(join(out, 'before.png'));
  await (await withPaintedSigns(sharp(source), join(out, 'signs.png'))).png().toFile(join(out, 'after.png'));
  writeFileSync(join(out, 'visibility.json'), JSON.stringify({ errors, visibility }, null, 2));
  console.log(JSON.stringify({ signs: data.s.length, errors, visibility }));
} finally { await browser.close(); }

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { CHROME, CHROME_ARGS, PIPELINE, ROOT } from '../src/paths.ts';
import { enuToPixel, tileCamera, useRegion } from '../src/camera.ts';
import type { TileObjects } from '../page/renderer.ts';

test('building families render deterministically with narrow and concave footprints', { skip: !existsSync(CHROME), timeout: 60_000 }, async () => {
  useRegion('israel-center');
  const c = tileCamera(0, 0), t = -c.pos[2] / c.dir[2];
  const cx = c.pos[0] + c.dir[0] * t, cy = c.pos[1] + c.dir[1] * t;
  const data: TileObjects = { b: [], t: [] };
  for (let style = 0; style < 6; style++) {
    const x = cx + (style % 3 - 1) * 60, y = cy + (Math.floor(style / 3) - 0.5) * 70;
    data.b.push([[[x, y], [x + 28, y], [x + 28, y + 22], [x, y + 22]], style === 3 ? 38 : 12, style, null]);
  }
  data.b.push([[[cx - 60, cy - 70], [cx - 30, cy - 70], [cx - 30, cy - 64], [cx - 54, cy - 64], [cx - 54, cy - 45], [cx - 60, cy - 45]], 9, 1, null]);
  data.b.push([[[cx + 40, cy - 70], [cx + 40.4, cy - 70], [cx + 40.4, cy - 50], [cx + 40, cy - 50]], 3, 1, null]);
  const bundle = await build({ entryPoints: [join(PIPELINE, 'page/renderer.ts')], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: [...CHROME_ARGS, '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const cached = join(ROOT, 'data/derived/kohav-yair');
    let real = false;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'iso.local') return route.abort();
      if (url.pathname === '/renderer.js') return route.fulfill({ body: bundle.outputFiles[0].text, contentType: 'text/javascript' });
      if (real && url.pathname.startsWith('/ground/')) {
        const file = join(cached, url.pathname.slice(1));
        return existsSync(file) ? route.fulfill({ body: readFileSync(file) }) : route.fulfill({ json: [] });
      }
      if (url.pathname === '/ground/meta.json') return route.fulfill({ json: { x0: -1000, y0: -1000, nx: 201, ny: 201, step: 10 } });
      if (url.pathname === '/ground/height.bin') return route.fulfill({ body: Buffer.from(new Float32Array(201 * 201).buffer) });
      if (url.pathname.startsWith('/ground/')) return route.fulfill({ json: [] });
      return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/renderer.js"></script>' });
    });
    const output = process.env.BUILDING_TEST_OUTPUT;
    if (output) await mkdir(output, { recursive: true });
    for (const size of [1024, 2560]) {
      await page.goto(`http://iso.local/?region=israel-center&ss=1&size=${size}`);
      await page.waitForFunction(() => window.ready);
      const first = await page.evaluate(data => window.renderTile(0, 0, data), data);
      await page.evaluate(data => window.renderTile(1, 0, data), data);
      const repeated = await page.evaluate(data => window.renderTile(0, 0, data), data);
      const png = Buffer.from(first.color.split(',')[1], 'base64');
      const originalPixels = await sharp(png).raw().toBuffer();
      const repeatedPixels = await sharp(Buffer.from(repeated.color.split(',')[1], 'base64')).raw().toBuffer();
      let maxDifference = 0;
      for (let i = 0; i < originalPixels.length; i++) maxDifference = Math.max(maxDifference, Math.abs(originalPixels[i] - repeatedPixels[i]));
      if (output) {
        await writeFile(join(output, `families-${size}.png`), png);
        if (maxDifference > 1) await writeFile(join(output, `repeat-${size}.png`), Buffer.from(repeated.color.split(',')[1], 'base64'));
      }
      assert.ok(maxDifference <= 1, `tile order preserves variants within GPU colour rounding: ${maxDifference}`);
      assert.ok(repeated.height === first.height, 'height pass stays deterministic');
      const stats = await sharp(png).stats();
      assert.ok(stats.channels.slice(0, 3).every(channel => channel.stdev > 10), 'fixture contains visible building detail');
    }
    const roof = await page.evaluate(data => window.renderTile(0, 0, data), {
      b: [[[[cx - 14, cy - 11], [cx + 14, cy - 11], [cx + 14, cy + 11], [cx - 14, cy + 11]], 6, 1, null]], t: [],
    } as TileObjects);
    const pixels = Buffer.from(roof.height, 'base64');
    const [px, py] = enuToPixel([cx, cy, 5.7]);
    const offset = ((255 - Math.floor(py / 4)) * 256 + Math.floor(px / 4)) * 4;
    const height = (pixels[offset] * 256 + pixels[offset + 1] - 10000) / 100;
    assert.ok(Math.abs(height - 5.7) < 0.03, `height pass follows the recessed roof deck: ${height}`);
    if (output && existsSync(join(cached, 'scene/93_-23.json'))) {
      real = true;
      await page.goto('http://iso.local/?region=israel-center&ss=2&size=2560');
      await page.waitForFunction(() => window.ready);
      const result = await page.evaluate(data => window.renderTile(93, -23, data), JSON.parse(readFileSync(join(cached, 'scene/93_-23.json'), 'utf8')));
      await writeFile(join(output, 'kohav-yair.png'), Buffer.from(result.color.split(',')[1], 'base64'));
    }
    assert.deepEqual(errors, [], 'GLSL and browser render without errors');
  } finally { await browser.close(); }
});

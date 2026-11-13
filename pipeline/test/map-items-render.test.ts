import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { CHROME, CHROME_ARGS, PIPELINE } from '../src/paths.ts';
import { axes, tileCamera, enuToPixel, useRegion } from '../src/camera.ts';
import type { BusinessSign } from '../src/map-items.ts';

test('browser render shapes exact names, clips them with depth and continues signs across tiles', { skip: !existsSync(CHROME), timeout: 60_000 }, async () => {
  useRegion('israel-center');
  const c = tileCamera(0, 0), { right } = axes(), z = 19.1;
  const t = (z - c.pos[2]) / c.dir[2];
  const x = c.pos[0] + c.dir[0] * t + right[0] * 128;
  const y = c.pos[1] + c.dir[1] * t + right[1] * 128;
  const ring: [number, number][] = [[x - 12, y], [x + 28, y], [x + 28, y + 15], [x - 12, y + 15]];
  const signs: BusinessSign[] = [
    { name: 'Café & Co.', p: [x, y - 0.08], angle: Math.PI, width: 10, height: 1.6, z: 2.7, roofRing: ring },
    { name: 'לחם טוב', p: [x + 15, y - 0.08], angle: Math.PI, width: 10, height: 1.6, z: 2.7, roofRing: ring },
  ];
  const bundle = await build({ entryPoints: [join(PIPELINE, 'page/renderer.ts')], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: [...CHROME_ARGS, '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors: string[] = []; page.on('pageerror', e => { errors.push(e.message); if (process.env.MAP_ITEMS_TEST_OUTPUT) console.log(e.message); });
    if (process.env.MAP_ITEMS_TEST_OUTPUT) page.on('console', message => console.log(message.text().slice(0, 600)));
    await page.route('http://iso.local/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/renderer.js') return route.fulfill({ body: bundle.outputFiles[0].text, contentType: 'text/javascript' });
      if (path === '/ground/meta.json') return route.fulfill({ json: { x0: -1000, y0: -1000, nx: 201, ny: 201, step: 10 } });
      if (path === '/ground/height.bin') return route.fulfill({ body: Buffer.from(new Float32Array(201 * 201).fill(z).buffer) });
      if (path === '/ground/features.json') return route.fulfill({ json: [{ k: 'street', l: [[x - 100, y - 14], [x + 100, y - 14]], w: 6 }] });
      if (path === '/ground/items.json') return route.fulfill({ json: [{ kind: 'bus-stop', id: 'fixture', p: [x + 24, y - 9], shelter: true, angle: 0 }] });
      return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/renderer.js"></script>' });
    });
    await page.goto('http://iso.local/?region=israel-center&ss=1&size=2560', { waitUntil: 'commit' });
    await page.waitForFunction(() => window.ready, null, { timeout: 20_000 });
    const output = process.env.MAP_ITEMS_TEST_OUTPUT;
    if (output) await mkdir(output, { recursive: true });
    const data = { b: [[ring, 10, 1, null] as [[number, number][], number, number, null]], t: [] as [number, number, number, number][], s: signs };
    const tiles: Buffer[] = [];
    const countAlpha = async (png: Buffer) => {
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let count = 0;
      for (let k = 3; k < data.length; k += info.channels) if (data[k] > 10) count++;
      return count;
    };
    for (const tx of [0, 1]) {
      const result = await page.evaluate(([tx, data]) => window.renderTile(tx, 0, data), [tx, data] as const);
      const pass = Buffer.from(result.signs.split(',')[1], 'base64');
      tiles.push(Buffer.from(result.color.split(',')[1], 'base64'));
      assert.ok(await countAlpha(pass) > 20, `sign crosses tile ${tx}`);
      if (output) await writeFile(join(output, `signs-${tx}.png`), pass);
    }
    const full = await sharp({ create: { width: 5120, height: 2560, channels: 3, background: '#ddd' } })
      .composite(tiles.map((input, i) => ({ input, left: i * 2560, top: 0 }))).png().toBuffer();
    if (output) {
      const [, py] = enuToPixel([x, y, z + 2.7]);
      await sharp(full).extract({ left: 2350, top: Math.round(py * 2.5) - 120, width: 650, height: 260 }).resize(1300, 520, { kernel: 'nearest' }).png().toFile(join(output, 'storefronts.png'));
    }
    const longName = await page.evaluate(data => window.renderTile(0, 0, data), {
      ...data, s: [{ ...signs[0], name: 'A business name '.repeat(30) }],
    });
    assert.equal(await countAlpha(Buffer.from(longName.signs.split(',')[1], 'base64')), 0, 'excessively long names stay omitted rather than becoming unreadable');
    // Put a tall building between the camera and the same sign; exact lettering must disappear.
    const blocker: [number, number][] = [[x - 30, y - 25], [x + 45, y - 25], [x + 45, y - 1], [x - 30, y - 1]];
    const blocked = await page.evaluate(data => window.renderTile(1, 0, data), { ...data, b: [...data.b, [blocker, 25, 1, null] as [[number, number][], number, number, null]] });
    assert.equal(await countAlpha(Buffer.from(blocked.signs.split(',')[1], 'base64')), 0, 'buildings occlude factual signage');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

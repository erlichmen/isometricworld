/** Isolated experiment; never writes pipeline caches, tiles, manifests or production dependencies. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync, openSync, closeSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import type { TileObjects } from '../page/renderer.ts';

const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'data/editor/render-comparison');
const source = join(root, 'data/derived/kohav-yair');
const native = createRequire(join(output, 'deps/package.json'));
const cases = [
  { id: 'commercial', title: 'Commercial buildings and Hebrew signage', x: 93, y: -23 },
  { id: 'residential', title: 'Dense residential footprints', x: 95, y: -21 },
  { id: 'vegetation', title: 'Mapped trees and terrain', x: 115, y: -24 },
];
const variants = ['chrome', 'node-canvas', 'skia-canvas', 'chrome-no-msaa', 'node-canvas-metal', 'skia-canvas-metal'] as const;
type Variant = typeof variants[number];
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const save = async (file: string, value: unknown) => writeFile(file, JSON.stringify(value, null, 2));

async function prepare() {
  const { build } = await import('esbuild');
  await mkdir(output, { recursive: true });
  const entry = join(root, 'pipeline/page/renderer.ts');
  const original = await readFile(entry, 'utf8');
  const inspect = `\nconst gl = renderer.getContext(); const debug = gl.getExtension('WEBGL_debug_renderer_info');
globalThis.__benchInfo = { version: gl.getParameter(gl.VERSION), vendor: gl.getParameter(gl.VENDOR), renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), attributes: gl.getContextAttributes(), maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE), three: THREE.REVISION };
globalThis.__benchGlError = () => gl.getError();\n`;
  const captures = [...original.matchAll(/await capturePng\(\)/g)];
  assert.equal(captures.length, 2, 'shared renderer must capture both colour and signs');
  for (const variant of ['browser', 'node', 'browser-no-msaa']) {
    const contents = (variant === 'browser-no-msaa' ? original.replace('antialias: true', 'antialias: false') : original) + inspect;
    const bundle = await build({ stdin: { contents, loader: 'ts', resolveDir: dirname(entry), sourcefile: entry }, bundle: true, format: 'esm', target: 'es2022', write: false, logLevel: 'silent' });
    await writeFile(join(output, `${variant}-renderer.mjs`), bundle.outputFiles[0].contents);
  }
}

async function worker(variant: Variant, size: number) {
  const started = performance.now();
  const sharp = (await import('sharp')).default;
  sharp.cache(false);
  if (process.env.BENCH_SHARP_THREADS) sharp.concurrency(Number(process.env.BENCH_SHARP_THREADS));
  const destination = join(output, `${variant}-${size}${process.env.BENCH_RUN_ID ? '-' + process.env.BENCH_RUN_ID : ''}`);
  await mkdir(destination, { recursive: true });
  const errors: string[] = [], warnings: string[] = [];
  let render: (x: number, y: number, data: unknown) => Promise<{ color: string; height: string; signs: string }>;
  let close = async () => {};
  let info: unknown;
  const globals = globalThis as any;
  if (variant.startsWith('chrome')) {
    const { chromium } = await import('playwright-core');
    const executable = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const browser = await chromium.launch({ executablePath: executable, headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
    close = () => browser.close();
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); else if (message.type() === 'warning') warnings.push(message.text()); });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'iso.local') return route.abort();
      if (url.pathname === '/renderer.js') return readFile(join(output, variant === 'chrome-no-msaa' ? 'browser-no-msaa-renderer.mjs' : 'browser-renderer.mjs')).then(body => route.fulfill({ body, contentType: 'text/javascript' }));
      if (url.pathname.startsWith('/ground/')) {
        const file = join(source, url.pathname.slice(1));
        return existsSync(file) ? readFile(file).then(body => route.fulfill({ body })) : route.fulfill({ status: 404 });
      }
      return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/renderer.js"></script>' });
    });
    await page.goto(`http://iso.local/?region=israel-center&ss=2&size=${size}`);
    await page.waitForFunction(() => window.ready, null, { timeout: 60_000 });
    info = { ...await page.evaluate(() => (globalThis as any).__benchInfo), browserVersion: browser.version() };
    render = async (x, y, data) => {
      const result = await page.evaluate(([x, y, data]) => window.renderTile(x, y, data as TileObjects), [x, y, data] as const);
      assert.equal(await page.evaluate(() => (globalThis as any).__benchGlError()), 0, 'browser GL error');
      return result;
    };
  } else {
    const cairo = variant.startsWith('node-canvas');
    const canvasModule = native(cairo ? 'canvas' : 'skia-canvas');
    const createCanvas = (width: number, height: number) => cairo ? canvasModule.createCanvas(width, height) : new canvasModule.Canvas(width, height);
    const createGL = native('gl');
    let gl: any;
    let width = 300, height = 150;
    const resize = () => gl?.getExtension('STACKGL_resize_drawingbuffer').resize(width, height);
    const canvas = {
      style: {},
      get width() { return width; }, set width(value) { width = value; resize(); },
      get height() { return height; }, set height(value) { height = value; resize(); },
      addEventListener() {}, removeEventListener() {}, setAttribute() {},
      getContext(kind: string, attributes: object) {
        assert.equal(kind, 'webgl2');
        gl ??= createGL(width, height, { ...attributes, createWebGL2Context: true });
        assert.ok(gl, 'native WebGL2 context');
        return gl;
      },
    };
    globals.window = globals;
    globals.self = globals;
    globals.location = { search: `?region=israel-center&ss=2&size=${size}` };
    globals.HTMLCanvasElement = canvasModule.Canvas;
    globals.document = { body: { appendChild() {} }, createElement: () => createCanvas(1, 1), createElementNS: () => canvas };
    globals.fetch = async (url: string) => {
      assert.ok(url.startsWith('/ground/'), 'Node renderer must only read local ground data');
      const file = join(source, url.slice(1));
      return existsSync(file) ? new Response(await readFile(file)) : new Response(null, { status: 404 });
    };
    globals.__capturePng = async (context: any, dimension: number) => {
      const pixels = Buffer.allocUnsafe(dimension * dimension * 4);
      context.readPixels(0, 0, dimension, dimension, context.RGBA, context.UNSIGNED_BYTE, pixels);
      // Browser PNG capture unpremultiplies transparent lettering pixels too.
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3];
        if (alpha > 0 && alpha < 255) for (let c = 0; c < 3; c++) pixels[i + c] = Math.min(255, Math.round(pixels[i + c] * 255 / alpha));
      }
      const png = await sharp(pixels, { raw: { width: dimension, height: dimension, channels: 4 } }).flip().png().toBuffer();
      return `data:image/png;base64,${png.toString('base64')}`;
    };
    const originalError = console.error, originalWarn = console.warn;
    console.error = (...args) => { errors.push(args.map(String).join(' ')); originalError(...args); };
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); originalWarn(...args); };
    await import(fileURLToPath(new URL(`file://${join(output, 'node-renderer.mjs')}`)));
    assert.ok(globals.ready, 'Node renderer initialized');
    // The RC masks public renderer strings; query the native prototype for diagnostics only.
    let nativeDriver: string | undefined;
    for (let prototype = gl; prototype; prototype = Object.getPrototypeOf(prototype)) {
      if (Object.hasOwn(prototype, 'getParameter')) nativeDriver = prototype.getParameter.call(gl, gl.RENDERER);
    }
    if (variant.endsWith('-metal')) assert.match(nativeDriver ?? '', /Metal/, 'Metal must actually be active');
    info = { ...globals.__benchInfo, sharpThreads: sharp.concurrency(), skiaThreads: cairo ? undefined : createCanvas(1, 1).engine.threads, uvThreads: Number(process.env.UV_THREADPOOL_SIZE ?? 4), nativeDriver, requestedPlatform: process.env.ANGLE_DEFAULT_PLATFORM ?? 'default' };
    render = async (x, y, data) => {
      const result = await globals.renderTile(x, y, data);
      assert.equal(gl.getError(), gl.NO_ERROR, 'native GL error');
      return result;
    };
    close = async () => { gl?.getExtension('STACKGL_destroy_context').destroy(); };
  }
  process.once('SIGTERM', () => { void close().finally(() => process.exit(143)); });
  const readyMs = performance.now() - started;
  process.send?.({ phase: 'ready', info, readyMs });
  const timings: Array<{ scene: string; round: number; ms: number }> = [];
  try {
    for (let round = 0; round < 6; round++) {
      if (round === 1 && process.env.BENCH_BARRIER) {
        const release = new Promise<void>(resolve => process.once('message', () => resolve()));
        process.send?.({ phase: 'warm' });
        await release;
      }
      for (const example of cases) {
      const data = await json(join(source, 'scene', `${example.x}_${example.y}.json`));
      const t0 = performance.now();
      const image = await render(example.x, example.y, data);
      assert.deepEqual(errors, [], 'shader and renderer errors must not be hidden');
      const rawColor = Buffer.from(image.color.split(',')[1], 'base64');
      const rawSigns = Buffer.from(image.signs.split(',')[1], 'base64');
      const color = await sharp(rawColor).resize(size, size, { kernel: 'lanczos3' }).png({ compressionLevel: 6 }).toBuffer();
      const signs = await sharp(rawSigns).resize(size, size).png().toBuffer();
      const elevation = Buffer.from(image.height, 'base64');
      assert.equal(elevation.length, 256 * 256 * 4);
      const heightPng = await sharp(elevation, { raw: { width: 256, height: 256, channels: 4 } }).flip().png().toBuffer();
      if (size === 2560) {
        // Match the editor detail build, which retains standard painter inputs as well.
        await sharp(rawColor).resize(1024, 1024, { kernel: 'lanczos3' }).png({ compressionLevel: 6 }).toBuffer();
        await sharp(rawSigns).resize(1024, 1024).png().toBuffer();
      }
      const ms = performance.now() - t0;
      assert.ok(ms > 0 && Number.isFinite(ms));
      timings.push({ scene: example.id, round, ms });
      if (round === 5) {
        const stats = await sharp(color).stats();
        assert.ok(stats.channels.slice(0, 3).some(channel => channel.stdev > 2), 'output must contain rendered content');
        for (const [suffix, bytes] of [['color', color], ['signs', signs], ['height', heightPng]] as const) await writeFile(join(destination, `${example.id}-${suffix}.png`), bytes);
      }
      process.send?.({ phase: 'tile', scene: example.id, round, ms });
    }
    }
    await save(join(destination, 'result.json'), { variant, size, supersampling: 2, readyMs, info, timings, errors, warnings: [...new Set(warnings)], nodeMaxRssKiB: process.resourceUsage().maxRSS });
  } finally { await close(); }
}

async function supervise(variant: Variant, size: number) {
  const directory = join(output, `${variant}-${size}${process.env.BENCH_RUN_ID ? '-' + process.env.BENCH_RUN_ID : ''}`);
  await mkdir(directory, { recursive: true });
  const log = openSync(join(directory, 'worker.log'), 'w');
  const launched = performance.now();
  const env = { ...process.env };
  if (variant.endsWith('-metal')) env.ANGLE_DEFAULT_PLATFORM = 'metal';
  else delete env.ANGLE_DEFAULT_PLATFORM;
  const child = fork(fileURLToPath(import.meta.url), ['--worker', variant, String(size)], { cwd: root, env, execArgv: ['--import', import.meta.resolve('tsx')], stdio: ['ignore', log, log, 'ipc'] });
  closeSync(log);
  let peakKiB = 0, readyMs: number | undefined, sampling = false;
  const run = promisify(execFile);
  const sample = async () => {
    if (sampling) return;
    sampling = true;
    try {
      const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,rss=']);
      const rows = stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
      const pids = new Set([child.pid]);
      let changed = true;
      while (changed) { changed = false; for (const [pid, parent] of rows) if (pids.has(parent) && !pids.has(pid)) { pids.add(pid); changed = true; } }
      peakKiB = Math.max(peakKiB, rows.filter(([pid]) => pids.has(pid)).reduce((sum, row) => sum + row[2], 0));
    } finally { sampling = false; }
  };
  const timer = setInterval(() => void sample(), 100);
  child.on('message', (message: any) => {
    if (message.phase === 'ready') readyMs = performance.now() - launched;
    if (message.phase === 'tile') console.log(`${variant} ${size} ${message.scene} ${message.round === 0 ? 'warmup' : 'measured'} ${(message.ms / 1000).toFixed(2)}s`);
  });
  const timeout = setTimeout(() => child.kill('SIGTERM'), 10 * 60_000);
  const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  clearInterval(timer); clearTimeout(timeout);
  const result = code === 0 ? await json(join(directory, 'result.json')) : { variant, size, failed: true, code, log: await readFile(join(directory, 'worker.log'), 'utf8') };
  return { ...result, startupFromSpawnMs: readyMs, wallMs: performance.now() - launched, sampledPeakProcessTreeRssMiB: peakKiB / 1024, peakProcessTreeRssMiB: Math.max(peakKiB / 1024, (result.nodeMaxRssKiB ?? 0) / 1024) };
}

const mode = process.argv[2];
if (mode === '--worker') {
  const variant = process.argv[3] as Variant, size = Number(process.argv[4]);
  assert.ok(variants.includes(variant) && [1024, 2560].includes(size));
  try { await worker(variant, size); process.exit(0); } catch (error) { console.error(error); process.exit(1); }
} else if (mode === '--prepare') {
  await prepare();
} else if (mode === '--control') {
  await prepare();
  const existing = await json(join(output, 'results.json'));
  existing.results = existing.results.filter((result: any) => result.variant !== 'chrome-no-msaa');
  for (const size of [1024, 2560]) existing.results.push(await supervise('chrome-no-msaa', size));
  await save(join(output, 'results.json'), existing);
} else if (mode === '--metal') {
  const existing = await json(join(output, 'results.json'));
  await writeFile(join(output, 'results-before-metal.json'), JSON.stringify(existing, null, 2), { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const files = [join(root, 'pipeline/page/renderer.ts'), ...cases.map(c => join(source, 'scene', `${c.x}_${c.y}.json`))];
  const before = await Promise.all(files.map(async file => ({ file, size: (await stat(file)).size, mtimeMs: (await stat(file)).mtimeMs })));
  const baseline = await stat(join(output, 'chrome-1024/commercial-color.png'));
  assert.ok(before.every(file => file.mtimeMs < baseline.mtimeMs), 'source files must match the earlier browser/OpenGL benchmark');
  await prepare();
  existing.results = existing.results.filter((result: any) => !result.variant.endsWith('-metal'));
  for (const size of [1024, 2560]) for (const variant of ['node-canvas-metal', 'skia-canvas-metal'] as const) {
    console.log(`Starting ${variant} at ${size}px`);
    existing.results.push(await supervise(variant, size));
    await save(join(output, 'results.json'), existing);
  }
  assert.deepEqual(await Promise.all(files.map(async file => ({ file, size: (await stat(file)).size, mtimeMs: (await stat(file)).mtimeMs }))), before, 'production source files must remain unchanged');
} else {
  assert.equal(mode, undefined, 'run without arguments');
  await prepare();
  const files = [join(root, 'pipeline/page/renderer.ts'), ...cases.map(c => join(source, 'scene', `${c.x}_${c.y}.json`))];
  const before = await Promise.all(files.map(async file => ({ file, size: (await stat(file)).size, mtimeMs: (await stat(file)).mtimeMs })));
  const results = [];
  for (const size of [1024, 2560]) for (const variant of variants) {
    console.log(`Starting ${variant} at ${size}px`);
    results.push(await supervise(variant, size));
    await save(join(output, 'results.json'), { hardware: { platform: os.platform(), architecture: os.arch(), cpu: os.cpus()[0].model, cpus: os.cpus().length, ramGiB: os.totalmem() / 1024 ** 3, node: process.version }, cases, results });
  }
  assert.deepEqual(await Promise.all(files.map(async file => ({ file, size: (await stat(file)).size, mtimeMs: (await stat(file)).mtimeMs }))), before, 'production renderer and scene files must remain unchanged');
  console.log(`Results: ${join(output, 'results.json')}`);
}

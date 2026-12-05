/** DOM/Canvas compatibility for one persistent renderer per child process. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import type { TileObjects } from '../page/renderer.ts';
import {validateBuildingStyle,type BuildingRenderStyle} from './building-style.ts';
import type { RenderedTile } from './render-output.ts';

export interface SkiaRuntimeOptions { bundle: string; source: string; region: string; size: number; ss: number; markers: string; threads: number; style?: BuildingRenderStyle }

export async function createSkiaRuntime(options: SkiaRuntimeOptions) {
  if (options.style) validateBuildingStyle(options.style);
  sharp.cache(false);
  sharp.concurrency(options.threads);
  const require = createRequire(import.meta.url);
  const { Canvas } = require('skia-canvas');
  const createGL = require('gl');
  let gl: any, width = 300, height = 150;
  const resize = () => gl?.getExtension('STACKGL_resize_drawingbuffer').resize(width, height);
  const canvas = {
    style: {},
    get width() { return width; }, set width(value) { width = value; resize(); },
    get height() { return height; }, set height(value) { height = value; resize(); },
    addEventListener() {}, removeEventListener() {}, setAttribute() {},
    getContext(kind: string, attributes: object) {
      assert.equal(kind, 'webgl2');
      gl ??= createGL(width, height, { ...attributes, createWebGL2Context: true });
      assert.ok(gl, 'Could not initialize native WebGL2; retry with --backend chrome');
      return gl;
    },
  };
  // The renderer expects browser globals; native Canvas/WebGL supply the actual pixels.
  const globals = globalThis as any;
  globals.window = globals; globals.self = globals; globals.renderStyle = options.style;
  globals.location = { search: '?' + new URLSearchParams({ region: options.region, size: String(options.size), ss: String(options.ss), markers: options.markers }) };
  globals.HTMLCanvasElement = Canvas;
  globals.document = { body: { appendChild() {} }, createElement: () => new Canvas(1, 1), createElementNS: () => canvas };
  const ground = resolve(options.source, 'ground');
  globals.fetch = async (url: string) => {
    if (typeof url !== 'string' || !url.startsWith('/ground/')) throw new Error('Renderer may only read local ground files');
    const file = resolve(options.source, '.' + url);
    if (!file.startsWith(ground + sep)) throw new Error('Invalid ground path');
    try { return new Response(await readFile(file)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response(null, { status: 404 }); throw error; }
  };
  globals.__capturePng = async (context: any, dimension: number) => {
    const pixels = Buffer.allocUnsafe(dimension * dimension * 4);
    context.readPixels(0, 0, dimension, dimension, context.RGBA, context.UNSIGNED_BYTE, pixels);
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = pixels[i + 3];
      if (alpha > 0 && alpha < 255) for (let c = 0; c < 3; c++) pixels[i + c] = Math.min(255, Math.round(pixels[i + c] * 255 / alpha));
    }
    const png = await sharp(pixels, { raw: { width: dimension, height: dimension, channels: 4 } }).flip().png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  };
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); originalError(...args); };
  let closed = false;
  const close = () => { if (closed) return; closed = true; gl?.getExtension('STACKGL_destroy_context').destroy(); console.error = originalError; };
  try {
    await import(pathToFileURL(options.bundle).href);
    assert.ok(globals.ready, 'Native renderer did not initialize');
    assert.ok(options.size * options.ss <= gl.getParameter(gl.MAX_TEXTURE_SIZE), 'Render resolution exceeds GPU texture limit');
    let driver: string | undefined;
    for (let prototype = gl; prototype; prototype = Object.getPrototypeOf(prototype)) {
      if (Object.hasOwn(prototype, 'getParameter')) driver = prototype.getParameter.call(gl, gl.RENDERER);
    }
    return {
      info: { driver, sharpThreads: sharp.concurrency(), skiaThreads: new Canvas(1, 1).engine.threads, uvThreads: Number(process.env.UV_THREADPOOL_SIZE ?? 4) },
      async render(x: number, y: number, data: TileObjects): Promise<RenderedTile> {
        const image = await globals.renderTile(x, y, data);
        assert.equal(gl.getError(), gl.NO_ERROR, 'Native WebGL rendering failed');
        assert.deepEqual(errors, [], 'Shader/renderer errors');
        return image;
      }, close,
    };
  } catch (error) { close(); throw error; }
}

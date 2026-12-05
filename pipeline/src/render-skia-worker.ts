import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSkiaRuntime } from './render-skia-runtime.ts';
import { writeRenderedTile } from './render-output.ts';
import type { SkiaWorkerInput } from './render-skia.ts';

const input = new Promise<SkiaWorkerInput>(resolve => process.once('message', value => resolve(value as SkiaWorkerInput)));
process.send?.({ type: 'boot' });
let runtime: Awaited<ReturnType<typeof createSkiaRuntime>> | undefined;
let closing = false;
function stop(code: number) {
  if (closing) return; closing = true;
  runtime?.close(); process.exit(code);
}
process.once('SIGTERM', () => stop(143));
process.once('SIGINT', () => stop(130));
process.once('disconnect', () => stop(1));
try {
  const options = await input;
  runtime = await createSkiaRuntime(options);
  process.send?.({ type: 'ready', info: runtime.info });
  for (const [x, y] of options.tiles) {
    const started = performance.now();
    let objects;
    try { objects = JSON.parse(await readFile(join(options.source, 'scene', `${x}_${y}.json`), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; objects = { b: [], t: [] }; }
    const image = await runtime.render(x, y, objects);
    await writeRenderedTile(options.output, x, y, image, options.size);
    process.send?.({ type: 'tile', x, y, seconds: (performance.now() - started) / 1000 });
  }
  runtime.close(); runtime = undefined;
  process.send?.({ type: 'done' }, () => stop(0));
} catch (error) {
  console.error(error);
  process.send?.({ type: 'failed', message: error instanceof Error ? error.message : String(error) }, () => stop(1));
}

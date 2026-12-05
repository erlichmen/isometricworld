import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkiaRuntimeOptions } from './render-skia-runtime.ts';

export interface SkiaWorkerInput extends SkiaRuntimeOptions { tiles: [number, number][]; output: string }
export interface SkiaRenderOptions extends SkiaWorkerInput {
  workers: number;
  onTile?: (x: number, y: number, seconds: number) => void;
}

export async function renderSkia(options: SkiaRenderOptions) {
  assert.ok(Number.isInteger(options.workers) && options.workers >= 1 && options.workers <= 16, 'Invalid worker count');
  assert.ok(Number.isInteger(options.threads) && options.threads >= 1 && options.threads <= 16, 'Invalid CPU thread count');
  assert.ok([1024, 2560].includes(options.size) && [1, 2, 3, 4].includes(options.ss), 'Invalid render resolution');
  assert.ok(options.tiles.every(tile => tile.length === 2 && tile.every(Number.isSafeInteger)), 'Invalid tile coordinates');
  assert.equal(new Set(options.tiles.map(tile => tile.join('_'))).size, options.tiles.length, 'Duplicate output tiles');
  if (!options.tiles.length) return [];
  for (const name of ['render', 'height', 'signs', ...(options.size === 2560 ? ['render-detail', 'signs-detail'] : [])]) await mkdir(join(options.output, name), { recursive: true });
  const workers = Math.min(options.workers, options.tiles.length);
  const children: ChildProcess[] = [];
  const info: unknown[] = [];
  let forceStop: ReturnType<typeof setTimeout> | undefined;
  let interrupted = false;
  const stop = () => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
    forceStop ??= setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill('SIGKILL'); }, 10_000);
  };
  const signal = () => { interrupted = true; stop(); };
  process.on('SIGTERM', signal); process.on('SIGINT', signal);
  const runs: Promise<void>[] = [];
  try {
    for (let index = 0; index < workers; index++) {
      // Balanced contiguous chunks preserve the ground cache without idle workers.
      const tiles = options.tiles.slice(Math.floor(index * options.tiles.length / workers), Math.floor((index + 1) * options.tiles.length / workers));
      const env = { ...process.env, SKIA_CANVAS_THREADS: process.env.SKIA_CANVAS_THREADS ?? '1', UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE ?? '1' };
      const child = fork(fileURLToPath(new URL('./render-skia-worker.ts', import.meta.url)), [], { execArgv: ['--import', import.meta.resolve('tsx')], env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      children.push(child);
      runs.push(new Promise<void>((resolve, reject) => {
        const remaining = new Set(tiles.map(tile => tile.join('_')));
        let failure: string | undefined;
        child.on('message', (value: unknown) => {
          const message = value as { type?: string; info?: unknown; x?: number; y?: number; seconds?: number; message?: string };
          try {
            if (message.type === 'boot') {
              const { workers: _workers, onTile: _callback, ...input } = options;
              child.send({ ...input, tiles });
            } else if (message.type === 'ready') info[index] = message.info;
            else if (message.type === 'failed') failure = message.message;
            else if (message.type === 'tile') {
              assert.ok(Number.isFinite(message.seconds) && message.seconds! > 0 && remaining.delete(`${message.x}_${message.y}`), 'Invalid worker completion');
              options.onTile?.(message.x!, message.y!, message.seconds!);
            }
          } catch (error) { failure = String(error); child.kill('SIGTERM'); }
        });
        child.once('error', reject);
        child.once('close', code => code === 0 && !remaining.size && !failure && !interrupted ? resolve()
          : reject(new Error(failure ?? `Skia worker ${index + 1} failed (exit ${code}, ${remaining.size} unfinished tiles). Retry with --backend chrome.`)));
      }));
    }
    await Promise.all(runs);
    return info;
  } catch (error) {
    stop();
    await Promise.allSettled(runs);
    throw error;
  } finally {
    if (forceStop) clearTimeout(forceStop);
    process.off('SIGTERM', signal); process.off('SIGINT', signal);
  }
}

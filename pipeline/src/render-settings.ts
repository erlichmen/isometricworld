import { availableParallelism, totalmem } from 'node:os';

export function renderSettings(args: { backend?: string; j?: string; 'cpu-threads'?: string }, env = process.env,
  hardware = { cpus: availableParallelism(), memory: totalmem() }) {
  const backend = args.backend ?? env.RENDER_BACKEND ?? 'skia';
  if (backend !== 'skia' && backend !== 'chrome') throw new Error('--backend must be skia or chrome');
  const bounded = Math.max(1, Math.min(backend === 'skia' ? 8 : 4, hardware.cpus - 2, Math.floor(hardware.memory / (8 * 1024 ** 3))));
  const workers = Number(args.j ?? env.RENDER_WORKERS ?? bounded);
  const threads = Number(args['cpu-threads'] ?? env.RENDER_CPU_THREADS ?? '4');
  if (!Number.isInteger(workers) || workers < 1 || workers > 16) throw new Error('-j must be an integer from 1 to 16');
  if (!Number.isInteger(threads) || threads < 1 || threads > 16) throw new Error('--cpu-threads must be an integer from 1 to 16');
  for (const key of ['SKIA_CANVAS_THREADS', 'UV_THREADPOOL_SIZE']) {
    if (env[key] !== undefined && (!/^\d+$/.test(env[key]!) || Number(env[key]) < 1 || Number(env[key]) > 128)) throw new Error(`${key} must be an integer from 1 to 128`);
  }
  return { backend, workers, threads } as const;
}

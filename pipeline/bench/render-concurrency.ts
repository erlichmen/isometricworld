/** Capacity experiment using the existing renderer workers; outputs are isolated per worker. */
import assert from 'node:assert/strict';
import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'data/editor/render-comparison');
const run = promisify(execFile);
const profile = process.env.BENCH_CPU_PROFILE;
if (profile) assert.match(profile, /^[a-z0-9-]+$/);
const resultFile = profile ? `cpu-tuning-${profile}.json` : 'concurrency.json';
const extend = process.argv.includes('--extend');
const results: any[] = extend ? JSON.parse(await readFile(join(output, 'concurrency.json'), 'utf8')).results.filter((row: any) => row.workers !== 16) : [];
const inputs = [profile ? join(output,'node-renderer.mjs') : join(root, 'pipeline/page/renderer.ts'), ...['93_-23', '95_-21', '115_-24'].map(tile => join(root, 'data/derived/kohav-yair/scene', tile + '.json'))];
const originalInputs = await Promise.all(inputs.map(file => readFile(file)));
let active: ReturnType<typeof fork>[] = [];
let interrupted = false;
process.once('SIGINT', () => { interrupted = true; for (const child of active) child.kill('SIGTERM'); process.exitCode = 130; });
const pressure = async () => {
  const { stdout } = await run('memory_pressure', ['-Q']);
  const free = Number(stdout.match(/free percentage: (\d+)%/)?.[1]);
  assert.ok(Number.isFinite(free));
  return free;
};
const system = async () => {
  const [swap, vm] = await Promise.all([run('sysctl', ['vm.swapusage']), run('vm_stat')]);
  return { swap: swap.stdout.trim(), vm: vm.stdout.trim(), memoryFreePct: await pressure() };
};
await mkdir(join(output, 'concurrency'), { recursive: true });
for (const variant of (profile ? ['skia-canvas'] : extend ? ['node-canvas', 'skia-canvas'] : ['chrome', 'node-canvas', 'skia-canvas'])) {
  if (interrupted) break;
  for (const count of (profile ? [8] : extend ? [16] : [1, 2, 4, 6, 8, 12])) {
    const before = await system();
    if (before.memoryFreePct < 20) { console.log('Skipping: low memory headroom'); break; }
    console.log(`Starting ${variant}: ${count} workers`);
    let warm = 0, completed = 0, started = 0, lastTile = 0, peakRssMiB = 0, minFreePct = before.memoryFreePct;
    let stopReason: string | undefined, sampling = false;
    const cpuSamples: number[] = [];
    const children: ReturnType<typeof fork>[] = [];
    active = children;
    const runs: string[] = [];
    const exits: Promise<number | null>[] = [];
    const kill = (reason: string) => { stopReason ??= reason; for (const child of children) child.kill('SIGTERM'); };
    for (let index = 0; index < count; index++) {
      const id = `${profile ? 'cpu-' + profile : 'parallel'}-${count}-${index}`;
      runs.push(id);
      const log = openSync(join(output, 'concurrency', `${variant}-${count}-${index}.log`), 'w');
      const env: NodeJS.ProcessEnv = { ...process.env, BENCH_RUN_ID: id, BENCH_BARRIER: '1' };
      delete env.ANGLE_DEFAULT_PLATFORM;
      const child = fork(join(root, 'pipeline/bench/render-comparison.ts'), ['--worker', variant, '2560'], { cwd: root, env, execArgv: ['--import', import.meta.resolve('tsx')], stdio: ['ignore', log, log, 'ipc'] });
      closeSync(log); children.push(child);
      child.on('message', (message: any) => {
        if (message.phase === 'warm' && ++warm === count) {
          started = performance.now(); for (const worker of children) worker.send({ phase: 'go' });
        }
        if (message.phase === 'tile' && message.round > 0) { completed++; lastTile = performance.now(); }
      });
      exits.push(new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => { if (code !== 0) kill(`worker exited ${code}`); resolve(code); }); }));
    }
    const sample = async () => {
      if (sampling) return; sampling = true;
      try {
        const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,rss=,pcpu=']);
        const rows = stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
        const pids = new Set(children.map(child => child.pid));
        let changed = true;
        while (changed) { changed = false; for (const [pid, parent] of rows) if (pids.has(parent) && !pids.has(pid)) { pids.add(pid); changed = true; } }
        const rss = rows.filter(([pid]) => pids.has(pid)).reduce((sum, row) => sum + row[2], 0) / 1024;
        peakRssMiB = Math.max(peakRssMiB, rss);
        if (started && completed < 15 * count) cpuSamples.push(rows.filter(([pid]) => pids.has(pid)).reduce((sum,row) => sum + row[3],0) / 100);
        minFreePct = Math.min(minFreePct, await pressure());
        if (rss > 24576 || minFreePct < 15) kill('memory headroom limit');
      } catch (error) { kill(`monitor failed: ${error}`); }
      finally { sampling = false; }
    };
    const timer = setInterval(() => void sample(), 1000);
    const timeout = setTimeout(() => kill('five minute timeout'), 300000);
    const codes = await Promise.all(exits);
    clearInterval(timer); clearTimeout(timeout);
    while (sampling) await new Promise(resolve => setTimeout(resolve, 25));
    const after = await system();
    let tileMs: number[] = [];
    if (!stopReason) {
      assert.equal(completed, 15 * count);
      for (const id of runs) {
        const worker = JSON.parse(await readFile(join(output, `${variant}-2560-${id}`, 'result.json'), 'utf8'));
        assert.deepEqual(worker.errors, []); assert.equal(worker.timings.length, 18);
        tileMs.push(...worker.timings.filter((t: any) => t.round > 0).map((t: any) => t.ms));
      }
    }
    const seconds = (lastTile - started) / 1000;
    const result = { variant, workers: count, completed, seconds, tilesPerSecond: stopReason ? null : completed / seconds, meanTileSeconds: tileMs.reduce((a,b)=>a+b,0) / tileMs.length / 1000, peakRssMiB, minFreePct, meanCpuCores: cpuSamples.reduce((a,b)=>a+b,0) / cpuSamples.length, codes, stopReason, before, after };
    results.push(result);
    await writeFile(join(output, resultFile), JSON.stringify({ date: '2026-11-21', size: 2560, supersampling: 2, measuredTilesPerWorker: 15, gpu: 'Apple M1 Max 24-core GPU', results }, null, 2));
    console.log(JSON.stringify({ ...result, before: undefined, after: undefined }));
    if (stopReason) break;
  }
}

assert.deepEqual(await Promise.all(inputs.map(file => readFile(file))), originalInputs, 'production input files must remain unchanged');

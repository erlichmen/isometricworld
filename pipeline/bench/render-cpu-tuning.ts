import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname,'../..');
const output = join(root,'data/editor/render-comparison');
const profiles = [
  {id:'default',sharp:undefined,skia:undefined,uv:undefined},
  {id:'one',sharp:1,skia:1,uv:1},
  {id:'two',sharp:2,skia:1,uv:1},
  {id:'four',sharp:4,skia:1,uv:1},
];
const results: any[] = [];
async function measure(profile: typeof profiles[number]) {
  console.log(`CPU profile: ${profile.id}`);
  const env: NodeJS.ProcessEnv = {...process.env, BENCH_CPU_PROFILE:profile.id};
  for(const [key,value] of Object.entries({BENCH_SHARP_THREADS:profile.sharp,SKIA_CANVAS_THREADS:profile.skia,UV_THREADPOOL_SIZE:profile.uv})) {
    if(value === undefined) delete env[key]; else (env as NodeJS.ProcessEnv)[key]=String(value);
  }
  const child=fork(join(root,'pipeline/bench/render-concurrency.ts'),[],{cwd:root,env,execArgv:['--import',import.meta.resolve('tsx')],stdio:'inherit'});
  const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  assert.equal(code,0);
  const raw=JSON.parse(await readFile(join(output,`cpu-tuning-${profile.id}.json`),'utf8'));
  const row=raw.results[0]; assert.ok(!row.stopReason && row.completed===120);
  const worker=JSON.parse(await readFile(join(output,`skia-canvas-2560-cpu-${profile.id}-8-0/result.json`),'utf8'));
  results.push({profile,...row,effective:worker.info});
  await writeFile(join(output,'cpu-tuning.json'),JSON.stringify({date:'2026-11-21',workers:8,size:2560,results},null,2));
}
for(const profile of profiles)await measure(profile);
const best=results.reduce((a,b)=>a.tilesPerSecond>b.tilesPerSecond?a:b);
await measure({id:'uv-four',sharp:best.effective.sharpThreads,skia:best.effective.skiaThreads,uv:4});

/** Compare CPU settings through the actual production worker/PNG path on cached unique tiles. */
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { renderSkia } from '../src/render-skia.ts';
const root=resolve(import.meta.dirname,'../..');
const source=join(root,'data/derived/kohav-yair');
const output=join(root,'data/editor/render-comparison');
const bundle=join(output,'production-renderer.mjs');
await build({entryPoints:[join(root,'pipeline/page/renderer.ts')],bundle:true,format:'esm',outfile:bundle,logLevel:'silent'});
const available=(await readdir(join(source,'scene'))).filter(name=>/^-?\d+_-?\d+\.json$/.test(name)).map(name=>name.replace('.json','').split('_').map(Number) as [number,number]);
available.sort((a,b)=>(Math.abs(a[0]-95)+Math.abs(a[1]+21))-(Math.abs(b[0]-95)+Math.abs(b[1]+21))||a[0]-b[0]||a[1]-b[1]);
const tiles=available.slice(0,96);assert.equal(tiles.length,96);
const run=promisify(execFile);
const clean=process.argv.includes('--clean');
const followup=clean||process.argv.includes('--followup');
const results: any[]=followup?JSON.parse(await readFile(join(output,'skia-production.json'),'utf8')).results:[];
const profiles: [string,number][]=clean?[['clean-four',4],['clean-one',1],['clean-default',10],['clean-four-repeat',4]]:followup?[['one-repeat',1],['default',10],['four-confirm',4],['one-confirm',1]]:[['one',1],['four',4],['four-repeat',4]];
for(const [id,threads] of profiles){
  console.log(`Production Skia: ${id}`);const directory=join(output,`production-skia-${id}`);await mkdir(directory,{recursive:true});
  let peakRssMiB=0,minFreePct=100,sampling=false;const cpu:number[]=[];
  const sample=async()=>{if(sampling)return;sampling=true;try{
    const {stdout}=await run('ps',['-axo','pid=,ppid=,rss=,pcpu=']);const rows=stdout.trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number));
    const pids=new Set([process.pid]);let changed=true;while(changed){changed=false;for(const [pid,parent]of rows)if(pids.has(parent)&&!pids.has(pid)){pids.add(pid);changed=true;}}
    const mine=rows.filter(([pid])=>pids.has(pid));peakRssMiB=Math.max(peakRssMiB,mine.reduce((sum,row)=>sum+row[2],0)/1024);cpu.push(mine.reduce((sum,row)=>sum+row[3],0)/100);
    const memory=await run('memory_pressure',['-Q']);minFreePct=Math.min(minFreePct,Number(memory.stdout.match(/free percentage: (\d+)%/)?.[1]));
    if(peakRssMiB>24576||minFreePct<15)process.kill(process.pid,'SIGTERM');
  }finally{sampling=false;}};
  const timer=setInterval(()=>void sample(),1000);let completed=0;const start=performance.now();
  let info:unknown[];
  try{info=await renderSkia({bundle,source,output:directory,region:'israel-center',size:2560,ss:2,markers:'',workers:8,threads,tiles,onTile:()=>{completed++;}});}
  finally{clearInterval(timer);while(sampling)await new Promise(resolve=>setTimeout(resolve,25));}
  const seconds=(performance.now()-start)/1000;assert.equal(completed,tiles.length);
  const row={id,threads,workers:8,completed,seconds,tilesPerSecond:completed/seconds,peakRssMiB,minFreePct,meanCpuCores:cpu.reduce((a,b)=>a+b,0)/cpu.length,info};results.push(row);
  await writeFile(join(output,'skia-production.json'),JSON.stringify({date:'2026-11-21',size:2560,ss:2,tiles,results},null,2));console.log(JSON.stringify(row));
}
// CPU tuning must not change geometry or any saved pixels.
for(const [x,y]of tiles)for(const pass of ['height','render','signs','render-detail','signs-detail']){
  const name=`${x}_${y}.png`;const baseline=await readFile(join(output,'production-skia-one',pass,name));
  for(const {id} of results.filter(row=>row.id!=='one'))assert.deepEqual(await readFile(join(output,`production-skia-${id}`,pass,name)),baseline,`CPU setting changed ${pass}/${name}`);
}
await writeFile(join(output,'skia-production.json'),JSON.stringify({date:'2026-11-21',size:2560,ss:2,tiles,results,confoundedProfiles:['one-repeat','default','four-confirm','one-confirm'],verification:{byteIdentical:true,filesCompared:(results.length-1)*tiles.length*5}},null,2));
console.log('All five output passes are byte-identical across CPU settings for all 96 tiles.');

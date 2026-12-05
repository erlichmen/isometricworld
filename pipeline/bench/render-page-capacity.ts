/** Exercise the production one-browser/multiple-page scheduler on isolated repeated cached tiles. */
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readFile, writeFile, mkdir, copyFile, symlink } from 'node:fs/promises';
import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'data/editor/render-comparison');
const source = join(root, 'data/derived/kohav-yair');
const directory = join(output, 'page-capacity');
const run = promisify(execFile);
await mkdir(directory, { recursive: true });
await copyFile(join(output, 'browser-renderer.mjs'), join(directory, 'renderer.js'));
await writeFile(join(directory, 'index.html'), '<script type="module" src="/renderer.js"></script>');
const original = await readFile(join(root, 'pipeline/src/render.ts'), 'utf8');
assert.equal(original.split('const outDir = join(DERIVED, areaName);').length, 2);
let code = original.replaceAll('from "./', 'from "../../../../pipeline/src/');
code = code.replace(/async function buildPage\(\) \{[\s\S]*?\nasync function openPage/, `async function buildPage() { return ${JSON.stringify(directory)}; }\nasync function openPage`);
code = code.replace('const outDir = join(DERIVED, areaName);', `const outDir = ${JSON.stringify(directory)};`);
code = code.replace('let tiles = areaTiles(area.bbox);', 'let tiles = Array.from({length: 32}, () => [[93,-23], [95,-21], [115,-24]]).flat() as [number,number][];');
code = code.replace('import { existsSync, mkdirSync', 'import { symlinkSync, existsSync, mkdirSync');
code = code.replace('const page = await openPage(browser, dist);', `const workerOut = join(outDir, 'worker-' + w);
        for (const folder of ['render','render-detail','height','signs','signs-detail']) mkdirSync(join(workerOut,folder),{recursive:true});
        if (!existsSync(join(workerOut,'scene'))) symlinkSync(join(outDir,'scene'),join(workerOut,'scene'));
        const page = await openPage(browser, dist);`);
code = code.replace('await renderOne(page, x, y, outDir);', 'await renderOne(page, x, y, workerOut);');
code = code.replace('const jobs = Math.min', "process.once('SIGTERM', () => { void browser.close().finally(() => process.exit(143)); });\n    const jobs = Math.min");
assert.ok(!code.includes('const outDir = join(DERIVED, areaName);'));
for (const name of ['ground', 'scene']) await symlink(join(source, name), join(directory, name)).catch(error => { if (error.code !== 'EEXIST') throw error; });
await writeFile(join(directory, 'run.ts'), code);
const results: any[] = process.argv.includes('--resume') ? JSON.parse(await readFile(join(output,'page-capacity.json'),'utf8')).results : [];
for (const workers of [1, 2, 3, 4, 6, 8, 12, 16]) {
  if (results.some(row => row.workers === workers)) continue;
  console.log(`Production page scheduler: ${workers} pages`);
  let peakRssMiB = 0, minFreePct = 100, sampling = false, failure: string | undefined;
  const before = await run('vm_stat');
  const child = fork(join(directory, 'run.ts'), ['kohav-yair', '--backend', 'chrome', '--cpu-threads', '10', '--detail', '--force', '-j', String(workers)], {cwd:root, env:{...process.env,CHROME_PATH:process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}, execArgv:['--import', import.meta.resolve('tsx')],stdio:['ignore','pipe','pipe','ipc']});
  let log = ''; child.stdout?.on('data', data => {log += data;}); child.stderr?.on('data', data => {log += data;});
  const sample = async () => {
    if (sampling) return; sampling = true;
    try {
      const {stdout} = await run('ps', ['-axo','pid=,ppid=,rss=']);
      const rows = stdout.trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number));
      const pids = new Set([child.pid]); let changed = true;
      while(changed){changed=false;for(const [pid,parent] of rows)if(pids.has(parent)&&!pids.has(pid)){pids.add(pid);changed=true;}}
      peakRssMiB=Math.max(peakRssMiB,rows.filter(([pid])=>pids.has(pid)).reduce((sum,row)=>sum+row[2],0)/1024);
      const memory=await run('memory_pressure',['-Q']);
      minFreePct=Math.min(minFreePct,Number(memory.stdout.match(/free percentage: (\d+)%/)?.[1]));
      if(peakRssMiB>24576||minFreePct<15){failure='memory headroom limit';child.kill('SIGTERM');}
    }catch(error){failure=String(error);child.kill('SIGTERM');}finally{sampling=false;}
  };
  const started=performance.now();
  const timer=setInterval(()=>void sample(),1000);
  const timeout=setTimeout(()=>{failure='five minute timeout';child.kill('SIGTERM');},300000);
  const exit=await new Promise<number|null>((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  const seconds=(performance.now()-started)/1000;
  clearInterval(timer);clearTimeout(timeout);while(sampling)await new Promise(resolve=>setTimeout(resolve,25));
  await writeFile(join(directory,`${workers}.log`),log);
  const after=await run('vm_stat');
  const completed=[...log.matchAll(/^  -?\d+_-?\d+: [\d.]+s$/gm)].length;
  if(!failure){assert.equal(exit,0,log);assert.equal(completed,96);assert.ok(!/FAILED|\[page\]/.test(log), log);
    for (const tile of ['93_-23','95_-21','115_-24']) { const image = sharp(join(directory,'worker-0','render-detail',tile+'.png')); const meta = await image.metadata(); assert.equal(meta.width,2560); assert.equal(meta.height,2560); assert.ok((await image.stats()).channels.slice(0,3).some(channel=>channel.stdev>2)); }}
  const count=(text:string)=>Number(text.match(/Swapouts:\s+(\d+)/)?.[1]);
  const result={workers,seconds,completed,tilesPerSecond:failure?null:completed/seconds,peakRssMiB,minFreePct,swapOutMiB:(count(after.stdout)-count(before.stdout))*16384/1024**2,failure};
  results.push(result);await writeFile(join(output,'page-capacity.json'),JSON.stringify({date:'2026-11-21',tiles:96,size:2560,results},null,2));console.log(JSON.stringify(result));
  if(failure)break;
}

assert.equal(await readFile(join(root, 'pipeline/src/render.ts'), 'utf8'), original, 'production scheduler source must remain unchanged');

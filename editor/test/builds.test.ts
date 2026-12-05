import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BuildManager, COPERNICUS_CREDIT, buildCamera, readBuildWorld, atomicJson, type BuildJob } from '../server/builds.ts';

const run = promisify(execFile);
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'isometric-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  const world = {
    regions: { sample: { title: 'Sample', origin: { lat: 32, lon: 34, h: 0 }, headingDeg: 30, country: 'Test', municipalities: [], credits: ['© OpenStreetMap contributors', 'Copernicus DEM © DLR, Airbus', 'Painted with AI'] } },
    areas: { sample: { title: 'Sample area', region: 'sample', bbox: [32, 34, 32.001, 34.001] as [number, number, number, number] } },
    cities: { sample: { title: 'Sample', region: 'sample', center: [32, 34] as [number, number], widthM: 1000 } }, defaultCity: 'sample',
  };
  for (const path of ['shared/src', 'pipeline/src', 'data/derived/sample/paint', 'data/web-state', 'data/web', 'web/public']) await mkdir(join(root, path), { recursive: true });
  await writeFile(join(root, 'shared/src/world.json'), JSON.stringify(world));
  await writeFile(join(root, '.env'), `CHROME_PATH=${process.execPath}\n`);
  const protectedFiles = ['data/derived/sample/paint/precious.png', 'data/web-state/precious.json', 'data/web/precious.bin', 'web/public/precious.bin', 'shared/src/world.json'];
  for (const file of protectedFiles.slice(0, -1)) await writeFile(join(root, file), 'preserve');
  const original = await Promise.all(protectedFiles.map(path => readFile(join(root, path))));
  const common = `import {appendFile,readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
const root=process.cwd();
const stage=import.meta.url.split('/').pop().replace('.ts','');
await appendFile(join(root,'order.log'),stage+'\\n');
console.log('fixture '+stage+' '+JSON.stringify(process.argv.slice(2)));
let mode=''; try {mode=await readFile(join(root,'mode'),'utf8')}catch{}
await new Promise(r=>setTimeout(r,100));
if(stage==='fetch'){await mkdir(join(root,'data/raw/sample'),{recursive:true});await writeFile(join(root,'data/raw/sample/cache.json'),'cached original bounds');}
if(mode==='fail-'+stage) throw new Error('fixture failed '+stage);
if(mode==='change-'+stage) await appendFile(join(root,'shared/src/world.json'),' ');
`;
  for (const stage of ['fetch', 'ground', 'scene']) await writeFile(join(root, 'pipeline/src', `${stage}.ts`), common);
  await writeFile(join(root, 'pipeline/src/render.ts'), common + `
if(process.argv.includes('--style-file')){const style=JSON.parse(await readFile(process.argv[process.argv.indexOf('--style-file')+1],'utf8'));if(!style.instructions)throw new Error('missing captured guidance');process.send?.({type:'codex-usage',callId:'00000000-0000-4000-8000-000000000009',usage:{inputTokens:120,cachedInputTokens:0,outputTokens:20}});}
const sharp=(await import(${JSON.stringify(import.meta.resolve('sharp'))})).default;
const world=JSON.parse(await readFile(join(root,'shared/src/world.json'),'utf8'));
const r=world.regions.sample;
const directory=join(root,'data/derived/sample');
for(const d of ['render','height'])await mkdir(join(directory,d),{recursive:true});
const camera={region:'sample',origin:r.origin,headingDeg:r.headingDeg,pitchDeg:45,mpp:0.25,tile:1024};
const tiles=mode==='zero'?[]:mode==='wide'?[{x:-1,y:2},{x:5,y:2}]:[{x:-1,y:2},{x:0,y:2}];
for(const {x,y} of tiles){
 if(mode==='missing'&&x===0)continue;
 const png=join(directory,'render',x+'_'+y+'.png');
 if(mode==='corrupt'&&x===0)await writeFile(png,'bad image');
 else await sharp({create:{width:1024,height:1024,channels:3,background:'#ff0000'}}).png().toFile(png);
 await sharp({create:{width:256,height:256,channels:3,background:'#000000'}}).png().toFile(join(directory,'height',x+'_'+y+'.png'));
 if(mode==='detail'||mode==='bad-detail'){
  await mkdir(join(directory,'render-detail'),{recursive:true});
  const size=mode==='detail'?2560:1024;
  await sharp({create:{width:size,height:size,channels:3,background:'#0088ff'}}).png().toFile(join(directory,'render-detail',x+'_'+y+'.png'));
 }
}
await writeFile(join(directory,'manifest.json'),JSON.stringify({area:'sample',bbox:world.areas.sample.bbox,camera,tiles,attributions:['Fixture municipality'],...(['detail','bad-detail'].includes(mode)?{detail:{tileSize:2560,mpp:0.1}}:{})}));
`);
  await writeFile(join(root, 'pipeline/src/classify.ts'), common + `
const output=process.argv[process.argv.indexOf('--output')+1];
process.send?.({type:'codex-usage',callId:'00000000-0000-4000-8000-000000000001',usage:{inputTokens:100,cachedInputTokens:50,outputTokens:10}});
await writeFile(output,JSON.stringify(mode==='bad-style'?{}:{instructions:'Low-rise detached housing; follow the measured geometry.',evidence:['Fixture open building tags'],uncertainties:['Roof materials are not tagged'],suggestedCharacter:'Unverified regional palette of cream facades.',geometryConstraints:['Preserve footprints and roof silhouettes.']}));
`);
  await writeFile(join(root, 'pipeline/src/paint.ts'), common + `
const sharp=(await import(${JSON.stringify(import.meta.resolve('sharp'))})).default;
const directory=join(process.argv[process.argv.indexOf('--output')+1],'paint');
await mkdir(directory,{recursive:true});
for(let i=0;i<2;i++){
 const path=join(directory,(i-1)+'_2.png');
 try{await readFile(path);console.log('reusing painting '+i);}
 catch(error){if(error.code!=='ENOENT')throw error;await sharp({create:{width:1024,height:1024,channels:3,background:'#0000ff'}}).png().toFile(path);}
 const usage={type:'codex-usage',callId:'00000000-0000-4000-8000-'+String(i+2).padStart(12,'0'),usage:{inputTokens:1000,cachedInputTokens:800,outputTokens:100}};
 process.send?.(usage); process.send?.(usage);
 process.send?.({type:'paint-progress',completed:i+1,total:2,preview:true});
 if(i===0&&mode==='paint-partial-failure')throw new Error('fixture paint interrupted');
 if(i===0&&mode==='paint-live'){
  for(let n=0;;n++){try{await readFile(join(root,'continue-paint'));break;}catch{if(n>200)throw new Error('paint barrier timed out');await new Promise(r=>setTimeout(r,50));}}
 }
}
`);
  await writeFile(join(root, 'pipeline/src/paint-preview.ts'), common + `
const sharp=(await import(${JSON.stringify(import.meta.resolve('sharp'))})).default;
const output=process.argv[process.argv.indexOf('--output')+1];
await mkdir(output,{recursive:true});
if(process.argv[process.argv.indexOf('--mode')+1]==='tiles'){
 const tiles=JSON.parse(await readFile(process.argv[process.argv.indexOf('--tiles')+1],'utf8'));
 await mkdir(join(output,'paint'),{recursive:true});
 for(const [i,tile] of tiles.entries()){
  await sharp({create:{width:1024,height:1024,channels:3,background:'#0000ff'}}).png().toFile(join(output,'paint',tile.x+'_'+tile.y+'.png'));
  process.send?.({type:'paint-progress',completed:i+1,total:tiles.length,preview:true});
  if(mode==='selected-partial-failure')throw new Error('fixture selected tile failure');
 }
}else{
 await sharp({create:{width:1024,height:1024,channels:3,background:'#00ff00'}}).png().toFile(join(output,'preview.png'));
 await writeFile(join(output,'framing.json'),JSON.stringify({span:2,originX:-1,originY:2}));
 process.send?.({type:'paint-progress',completed:1,total:1,preview:true});
}
`);
  const manager = new BuildManager(root), { revision } = await readBuildWorld(root);
  const unchanged = async () => { for (let i = 0; i < protectedFiles.length; i++) assert.deepEqual(await readFile(join(root, protectedFiles[i])), original[i], protectedFiles[i]); };
  return { root, world, manager, revision, unchanged };
}
async function finished(manager: BuildManager) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const state = await manager.snapshot('sample');
    if (state.job && state.job.status !== 'running' && !state.active) return state.job;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Fixture build timed out');
}

test('shared OSM load validates saved geometry, excludes other writers and permits a subsequent build', async t => {
  const f = await fixture(t);
  await assert.rejects(f.manager.loadOsm('sample', 'stale', { load: async () => { throw new Error('must not download'); } }), /Configuration changed/);
  await assert.rejects(f.manager.loadOsm('../escape', f.revision, { load: async () => { throw new Error('must not download'); } }), /Invalid area/);
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = f.manager.loadOsm('sample', f.revision, { load: async (name, area, region) => {
    assert.equal(name, 'sample'); assert.deepEqual(area, f.world.areas.sample); assert.deepEqual(region, f.world.regions.sample);
    entered();
    await new Promise<void>(resolve => { release = resolve; });
    return { type: 'FeatureCollection', features: [] };
  } });
  await started;
  await assert.rejects(f.manager.start('sample', f.revision), /Another build|active/);
  await assert.rejects(f.manager.withSaveLock(async () => {}), /Another build|active/);
  release(); await pending;
  await assert.rejects(access(join(f.root, 'order.log')), /ENOENT/, 'loading OSM must not run render stages');
  await f.manager.start('sample', f.revision);
  assert.equal((await finished(f.manager)).status, 'succeeded', 'OSM provenance allows the first build to reuse loaded raw data');
  await f.unchanged();
});

test('detached build survives launching server exit, reattaches, orders stages and preserves protected files', async t => {
  const f = await fixture(t);
  const entry = `import {BuildManager} from ${JSON.stringify(new URL('../server/builds.ts', import.meta.url).href)}; const job=await new BuildManager(${JSON.stringify(f.root)}).start('sample',${JSON.stringify(f.revision)});console.log(JSON.stringify(job));`;
  const launched = await run(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', entry], { timeout: 5000 });
  const start: BuildJob = JSON.parse(launched.stdout);
  assert.equal(start.status, 'running');
  const reloaded = new BuildManager(f.root);
  assert.equal((await reloaded.snapshot('sample')).active?.id, start.id);
  await assert.rejects(reloaded.start('sample', f.revision), /Another build/);
  await assert.rejects(reloaded.withSaveLock(async () => 'write'), /Another build/);
  const job = await finished(reloaded);
  assert.equal(job.status, 'succeeded', job.log);
  assert.deepEqual(job.paintEstimate, { tiles: 2, windows: 8 });
  assert.deepEqual(job.completedStages, ['fetch', 'ground', 'scene', 'render', 'preview']);
  assert.equal(await readFile(join(f.root, 'order.log'), 'utf8'), 'fetch\nground\nscene\nrender\n');
  assert.match(job.log, /fixture render \["sample","--backend","skia","-j","\d+","--cpu-threads","\d+","--force","--detail"\]/);
  assert.ok(job.credits.includes(COPERNICUS_CREDIT));
  assert.ok(job.credits.includes('Fixture municipality'));
  const metadata = await sharp(await reloaded.preview(job.id)).metadata();
  assert.equal(metadata.width, 2048); assert.equal(metadata.height, 1024);
  assert.match(await reloaded.previewDescriptor(job.id), /Width="2048" Height="1024"/);
  const tiled = await reloaded.previewTile(job.id, 11, 0, 0);
  assert.equal((await sharp(tiled).metadata()).width, 512);
  await assert.rejects(reloaded.previewTile(job.id, 11, 4, 0), /Invalid preview tile/);
  await writeFile(join(f.root, 'data/derived/sample/render/-1_2.png'), 'changed by a later rebuild');
  assert.equal((await sharp(await reloaded.previewTile(job.id, 11, 1, 0)).metadata()).width, 512, 'preview uses its immutable source snapshot');
  await assert.rejects(reloaded.preview('../bad'), /Invalid build/);
  await f.unchanged();
});

test('detailed raw previews snapshot 10 cm tiles while retaining painter input dimensions', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), 'detail');
  await f.manager.start('sample', f.revision);
  const job = await finished(f.manager);
  assert.equal(job.status, 'succeeded', job.log);
  assert.match(await f.manager.previewDescriptor(job.id), /Width="5120" Height="2560"/);
  const tile = await sharp(await f.manager.previewTile(job.id, 13, 0, 0)).removeAlpha().raw().toBuffer();
  assert.deepEqual([...tile.subarray(0, 3)], [0, 136, 255], 'native preview uses detailed source, not red painter input');
  assert.equal((await sharp(join(f.root, 'data/derived/sample/render/-1_2.png')).metadata()).width, 1024);
  assert.equal((await sharp(join(f.root, 'data/derived/sample/height/-1_2.png')).metadata()).width, 256);
  await f.unchanged();
});

test('invalid detail output fails instead of advertising a high-resolution preview', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), 'bad-detail');
  await f.manager.start('sample', f.revision);
  const job = await finished(f.manager);
  assert.equal(job.status, 'failed');
  assert.match(job.log, /Invalid preview render/);
  assert.equal(job.previewDziUrl, undefined);
  await f.unchanged();
});

test('Vite SSR-loaded backend resolves the native worker and tsx loader', async t => {
  const f = await fixture(t), { createServer } = await import('vite');
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, cacheDir: join(f.root, '.vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
  t.after(() => server.close());
  const module = await server.ssrLoadModule('/server/builds.ts');
  const manager = new module.BuildManager(f.root) as BuildManager;
  await manager.start('sample', f.revision);
  const job = await finished(manager);
  assert.equal(job.status, 'succeeded', job.log);
  await f.unchanged();
});

test('validation refuses stale revisions, unknown or oversized areas, stale cached camera and saves block builds', async t => {
  const f = await fixture(t);
  await assert.rejects(f.manager.start('sample', 'old'), /changed on disk/);
  await assert.rejects(f.manager.start('../sample', f.revision), /Invalid area/);
  await assert.rejects(f.manager.start('unknown', f.revision), /Unknown saved/);
  await f.manager.withSaveLock(async () => {
    await assert.rejects(f.manager.start('sample', f.revision), /Another build/);
  });
  f.world.areas.sample.bbox[2] = 33;
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  await assert.rejects(f.manager.start('sample', (await readBuildWorld(f.root)).revision), /0.25 degrees/);
  f.world.areas.sample.bbox[2] = 32.001;
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  await writeFile(join(f.root, 'data/derived/sample/manifest.json'), JSON.stringify({ area: 'sample', bbox: f.world.areas.sample.bbox, camera: { ...buildCamera(f.world, 'sample'), headingDeg: 31 }, tiles: [] }));
  await assert.rejects(f.manager.start('sample', f.revision), /bounds or camera differ/);
  await writeFile(join(f.root, 'data/derived/sample/manifest.json'), JSON.stringify({ area: 'sample', bbox: [0, 0, 1, 1], camera: buildCamera(f.world, 'sample'), tiles: [] }));
  await assert.rejects(f.manager.start('sample', f.revision), /bounds or camera differ/);
});

test('simultaneous managers admit one build and cap preview dimensions at 4096 pixels', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), 'wide');
  const attempts = await Promise.allSettled([f.manager.start('sample', f.revision), new BuildManager(f.root).start('sample', f.revision)]);
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter(a => a.status === 'rejected').length, 1);
  const job = await finished(f.manager);
  assert.equal(job.status, 'succeeded', job.log);
  const image = await sharp(await f.manager.preview(job.id)).metadata();
  assert.ok(image.width! <= 4096 && image.width! > 2048); assert.ok(image.height! <= 4096);
  await f.unchanged();
});

test('a status request beginning before start cannot interrupt the newly published job', async t => {
  const f = await fixture(t);
  const internal = f.manager as unknown as { active: () => Promise<BuildJob | null> };
  const original = internal.active.bind(f.manager);
  let resume!: () => void, observed!: () => void, first = true;
  const read = new Promise<void>(resolve => { observed = resolve; });
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  internal.active = async () => {
    const result = await original();
    if (first) { first = false; observed(); await barrier; }
    return result;
  };
  const polling = f.manager.snapshot('sample');
  await read;
  const started = await new BuildManager(f.root).start('sample', f.revision);
  resume();
  const state = await polling;
  assert.equal(state.active?.id, started.id);
  assert.equal(state.job?.status, 'running');
  assert.equal((await finished(f.manager)).status, 'succeeded');
});

test('interrupted worker retains disk ownership while its process group can still write', async t => {
  const f = await fixture(t), id = '12345678-1234-4234-8234-123456789abc';
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 700)'], { detached: true, stdio: 'ignore' });
  const exit = new Promise<void>((resolve, reject) => { child.once('exit', () => resolve()); child.once('error', reject); });
  child.unref();
  await mkdir(f.manager.jobDirectory(id), { recursive: true });
  await f.manager.writeJob({ id, area: 'sample', region: 'sample', title: 'Sample', status: 'running', stage: 'fetch', completedStages: [], startedAt: new Date(0).toISOString(), log: '', credits: [] });
  await mkdir(join(f.root, 'data/editor/build.lock'));
  await writeFile(join(f.root, 'data/editor/build.lock/dead'), '');
  await atomicJson(f.manager.lockPath, { id, token: 'dead', pid: 2147483647, groupPid: child.pid });
  const state = await f.manager.snapshot('sample');
  assert.equal(state.active?.status, 'interrupted');
  assert.match(state.active?.message ?? '', /still running/);
  await assert.rejects(f.manager.start('sample', f.revision), /Another build/);
  await assert.rejects(f.manager.withSaveLock(async () => {}), /Another build/);
  await exit;
  assert.equal((await f.manager.snapshot('sample')).active, null);
  await writeFile(join(f.manager.jobDirectory(id), 'output.log'), 'x'.repeat(100000));
  assert.equal((await f.manager.snapshot('sample')).job?.log.length, 64 * 1024);
});

test('failed stages retain logs and allow a fresh retry', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), 'fail-ground');
  await f.manager.start('sample', f.revision);
  const failed = await finished(f.manager);
  assert.equal(failed.status, 'failed'); assert.equal(failed.stage, 'ground');
  assert.match(failed.log, /fixture failed ground/);
  assert.deepEqual(failed.completedStages, ['fetch']);
  await assert.rejects(f.manager.preview(failed.id), /completed preview/);
  await writeFile(join(f.root, 'mode'), '');
  const retry = await f.manager.start('sample', f.revision);
  assert.notEqual(retry.id, failed.id);
  assert.equal((await finished(f.manager)).status, 'succeeded');
  await f.unchanged();
});

for (const mode of ['missing', 'corrupt', 'zero']) test(`successful render exit with ${mode} output fails preview validation`, async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), mode);
  await f.manager.start('sample', f.revision);
  const job = await finished(f.manager);
  assert.equal(job.status, 'failed'); assert.equal(job.stage, 'preview');
  assert.match(job.message!, mode === 'zero' ? /no tiles/ : /missing or corrupt/);
  await assert.rejects(f.manager.preview(job.id), /completed preview/);
  await f.unchanged();
});

test('revision changes during a stage stop following stages', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), 'change-fetch');
  await f.manager.start('sample', f.revision);
  const job = await finished(f.manager);
  assert.equal(job.status, 'failed'); assert.match(job.message!, /Configuration changed/);
  assert.equal(await readFile(join(f.root, 'order.log'), 'utf8'), 'fetch\n');
});

test('failed pre-manifest builds cannot reuse raw data after changing bounds; legacy raw caches need provenance', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'mode'), 'fail-ground');
  await f.manager.start('sample', f.revision);
  assert.equal((await finished(f.manager)).status, 'failed');
  const cache = join(f.root, 'data/raw/sample/cache.json'), before = await readFile(cache);
  f.world.areas.sample.bbox[2] = 32.002;
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  await assert.rejects(f.manager.start('sample', (await readBuildWorld(f.root)).revision), /Cached raw data.*new area identifier/);
  assert.deepEqual(await readFile(cache), before);
  const legacy = await fixture(t);
  await mkdir(join(legacy.root, 'data/raw/sample'), { recursive: true });
  await writeFile(join(legacy.root, 'data/raw/sample/cache.json'), 'legacy cache');
  await assert.rejects(legacy.manager.start('sample', legacy.revision), /Cached raw data.*unverified/);
  assert.equal(await readFile(join(legacy.root, 'data/raw/sample/cache.json'), 'utf8'), 'legacy cache');
});

test('dead disk owners become interrupted and permit retry without signaling any process', async t => {
  const f = await fixture(t);
  const id = '12345678-1234-4234-8234-123456789abc';
  await mkdir(f.manager.jobDirectory(id), { recursive: true });
  await f.manager.writeJob({ id, area: 'sample', region: 'sample', title: 'Sample', status: 'running', stage: 'fetch', completedStages: [], startedAt: new Date(0).toISOString(), log: '', credits: [] });
  await mkdir(join(f.root, 'data/editor/build.lock'));
  await writeFile(join(f.root, 'data/editor/build.lock/dead'), '');
  await atomicJson(f.manager.lockPath, { id, token: 'dead', pid: 2147483647 });
  const state = await f.manager.snapshot('sample');
  assert.equal(state.active, null); assert.equal(state.job?.status, 'interrupted');
  await assert.rejects(access(f.manager.lockPath));
  await f.manager.start('sample', f.revision);
  assert.equal((await finished(f.manager)).status, 'succeeded');
});

test('painting streams partial previews and counts, survives reload and holds the build/save lock', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision);
  const raw = await finished(f.manager);
  const rawBytes = await f.manager.preview(raw.id);
  await writeFile(join(f.root, 'order.log'), '');
  await writeFile(join(f.root, 'mode'), 'paint-live');
  // Painting existing renders does not require an installed browser.
  await writeFile(join(f.root, '.env'), 'CHROME_PATH=/missing/browser\n');
  const started = await f.manager.start('sample', f.revision, 'paint');
  const reloaded = new BuildManager(f.root);
  let partial: BuildJob | null = null;
  for (let n = 0; n < 100; n++) {
    partial = (await reloaded.snapshot('sample')).job;
    if (partial?.progress?.completed === 1 && partial.previewVersion! >= 2) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(partial?.id, started.id);
  assert.equal(partial?.status, 'running');
  assert.deepEqual(partial?.progress, { completed: 1, total: 2 });
  assert.deepEqual(partial?.codexUsage, { inputTokens: 1100, cachedInputTokens: 850, outputTokens: 110 }, 'classification and paint usage stream once per call, including duplicate reports');
  assert.ok(partial!.previewVersion! >= 2);
  const partialBytes = await reloaded.preview(started.id);
  assert.notDeepEqual(partialBytes, rawBytes);
  const pixels = await sharp(partialBytes).raw().toBuffer();
  assert.ok(pixels[2] > 200 && pixels[0] < 30, 'finished tile is painted blue');
  const right = 1500 * 3;
  assert.ok(pixels[right] > 200 && pixels[right + 2] < 30, 'unfinished tile keeps its raw red render');
  await assert.rejects(reloaded.start('sample', f.revision), /Another build/);
  await assert.rejects(reloaded.start('sample', f.revision, 'paint'), /Another build/);
  await assert.rejects(reloaded.withSaveLock(async () => {}), /Another build/);
  await writeFile(join(f.root, 'continue-paint'), '');
  const done = await finished(reloaded);
  assert.equal(done.status, 'succeeded', done.log);
  assert.equal(done.kind, 'paint');
  assert.deepEqual(done.progress, { completed: 2, total: 2 });
  assert.deepEqual(done.codexUsage, { inputTokens: 2100, cachedInputTokens: 1650, outputTokens: 210 });
  assert.deepEqual(done.completedStages, ['classify', 'paint', 'preview']);
  assert.ok(done.credits.includes('Painted with AI'));
  assert.ok(done.credits.includes('Fixture municipality'));
  assert.notDeepEqual(await reloaded.preview(done.id), partialBytes);
  assert.match(await readFile(join(f.root, 'order.log'), 'utf8'), /^classify\npaint\n$/);
  await f.unchanged();
});

test('failed painting retains a readable preview and resumes saved art without rebuilding', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision);
  await finished(f.manager);
  await writeFile(join(f.root, 'mode'), 'paint-partial-failure');
  await f.manager.start('sample', f.revision, 'paint');
  const failed = await finished(f.manager);
  assert.equal(failed.status, 'failed');
  assert.match(failed.log, /fixture paint interrupted/);
  assert.deepEqual(failed.progress, { completed: 1, total: 2 });
  assert.ok((await f.manager.preview(failed.id)).length);
  const path = join(f.manager.paintDirectory(failed), 'paint/-1_2.png');
  const preserved = await readFile(path);
  await writeFile(join(f.root, 'mode'), '');
  await f.manager.start('sample', f.revision, 'paint');
  const retry = await finished(f.manager);
  assert.equal(retry.status, 'succeeded', retry.log);
  assert.match(retry.log, /reusing painting 0/);
  assert.deepEqual(await readFile(path), preserved);
  await f.unchanged();
});

test('painting requires matching saved render provenance before launching', async t => {
  const f = await fixture(t);
  await assert.rejects(f.manager.start('sample', f.revision, 'paint'), /manifest is missing/);
  await f.manager.start('sample', f.revision);
  await finished(f.manager);
  f.world.areas.sample.bbox[2] = 32.002;
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  await assert.rejects(f.manager.start('sample', (await readBuildWorld(f.root)).revision, 'paint'), /bounds or camera differ/);
  await assert.rejects(f.manager.start('sample', 'stale', 'paint'), /changed on disk/);
});

test('OSM refresh is a durable raw build with fresh-download flag and preserved paintings', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision, undefined, 'final', true);
  const job = await finished(f.manager);
  assert.equal(job.status, 'succeeded', job.log);
  assert.equal(job.refreshOsm, true);
  assert.deepEqual(job.completedStages, ['fetch', 'ground', 'scene', 'render', 'preview']);
  assert.match(job.log, /fixture fetch \["sample","--refresh-osm"\]/);
  assert.match(job.log, /fixture render \["sample","--backend","skia","-j","\d+","--cpu-threads","\d+","--force","--detail"\]/);
  const input = JSON.parse(await readFile(join(f.manager.jobDirectory(job.id), 'input.json'), 'utf8'));
  assert.equal(input.refreshOsm, true);
  await f.unchanged();
});

test('draft jobs classify automatically and isolate their one-image output; retired style tests cannot start', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision);
  await finished(f.manager);
  await writeFile(join(f.root, 'order.log'), '');
  await assert.rejects(f.manager.start('sample', f.revision, 'paint', 'test'), /Invalid painting mode/);
  for (const mode of ['draft', 'draft'] as const) {
    await f.manager.start('sample', f.revision, 'paint', mode);
    const job = await finished(f.manager);
    assert.equal(job.status, 'succeeded', job.log);
    assert.equal(job.mode, mode);
    assert.deepEqual(job.progress, { completed: 1, total: 1 });
    const image = await sharp(await f.manager.preview(job.id)).metadata();
    assert.equal(image.width, 2048); assert.equal(image.height, 1024);
    assert.ok(job.previewDziUrl, "quick paints are shown in the full mixed map");
    assert.equal(f.manager.paintDirectory(job), join(f.manager.jobDirectory(job.id), 'art'));
    assert.match(job.style!.instructions, /Low-rise/);
    assert.deepEqual((await f.manager.snapshot('sample')).style, job.style);
    await assert.rejects(access(join(f.root, 'data/derived/sample/paint-styles')));
    await assert.rejects(access(join(f.root, 'data/derived/sample/paint-selection.json')));
  }
  assert.equal(await readFile(join(f.root, 'order.log'), 'utf8'), 'classify\npaint-preview\npaint-preview\n', 'the second quick job reuses the saved classification');
  await f.unchanged();
});

test('selected jobs validate manifest coordinates, dispatch selections and mix completed tiles with older drafts', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision); const raw = await finished(f.manager);
  assert.deepEqual((await f.manager.selectionPreview(raw.id)).grid.tiles, [{ x: -1, y: 2 }, { x: 0, y: 2 }]);
  for (const tiles of [undefined, [], [{ x: 20, y: 2 }], [{ x: -1, y: 2 }, { x: -1, y: 2 }], [{ x: -1.5, y: 2 }]])
    await assert.rejects(f.manager.start('sample', f.revision, 'paint', 'tiles', false, tiles), /Select|selected|render/);
  await assert.rejects(f.manager.start('sample', f.revision, 'paint', 'draft', false, [{ x: -1, y: 2 }]), /requires selected-tile/);
  await f.manager.start('sample', f.revision, 'paint', 'draft'); await finished(f.manager);
  delete raw.previewGrid; await f.manager.writeJob(raw);
  assert.deepEqual((await f.manager.snapshot('sample')).job?.paintEstimate, { tiles: 2, windows: 8 }, 'older previews use known manifest tiles for the estimate');
  const legacy = await f.manager.selectionPreview(raw.id);
  assert.match(legacy.tileSource, /selection-v\d+\.dzi$/);
  const legacyVersion = Number(/selection-v(\d+)/.exec(legacy.tileSource)![1]);
  const legacyPixels = await sharp(await f.manager.previewTile(raw.id, 11, 0, 0, legacyVersion, true)).removeAlpha().raw().toBuffer();
  assert.ok(legacyPixels[1] > 200 && legacyPixels[0] < 30, 'legacy selection shows the ready area draft instead of discarding paintings');
  assert.equal((await f.manager.readJob(raw.id)).previewGrid, undefined, 'preparing an older preview does not rewrite its job record');
  await f.manager.start('sample', f.revision, 'paint', 'tiles', false, [{ x: -1, y: 2 }]);
  const selected = await finished(f.manager);
  assert.equal(selected.status, 'succeeded', selected.log);
  assert.deepEqual(selected.tiles, [{ x: -1, y: 2 }]);
  assert.deepEqual(selected.progress, { completed: 1, total: 1 });
  assert.match(selected.log, /--tiles/);
  const image = await sharp(await f.manager.preview(selected.id)).removeAlpha().raw().toBuffer();
  assert.ok(image[2] > 200 && image[0] < 30, 'selected tile is blue');
  assert.ok(image[1500 * 3 + 1] > 200 && image[1500 * 3] < 30, 'area draft fills the unpainted tile');
  await f.manager.start('sample', f.revision, 'paint', 'tiles', false, [{ x: 0, y: 2 }]);
  const next = await finished(f.manager);
  assert.equal(next.status, 'succeeded', next.log);
  const mixed = await sharp(await f.manager.preview(next.id)).removeAlpha().raw().toBuffer();
  assert.ok(mixed[2] > 200 && mixed[1500 * 3 + 2] > 200, 'ready selected tiles survive subsequent jobs');
  await assert.rejects(access(join(f.root, 'data/derived/sample/paint-selection.json')));
  await f.unchanged();
});

test('selected-tile failure keeps the completed mixed preview and leaves unselected tiles raw', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision); await finished(f.manager);
  await writeFile(join(f.root, 'mode'), 'selected-partial-failure');
  await f.manager.start('sample', f.revision, 'paint', 'tiles', false, [{ x: -1, y: 2 }, { x: 0, y: 2 }]);
  const failed = await finished(f.manager);
  assert.equal(failed.status, 'failed'); assert.deepEqual(failed.progress, { completed: 1, total: 2 });
  const image = await sharp(await f.manager.preview(failed.id)).removeAlpha().raw().toBuffer();
  assert.ok(image[2] > 200 && image[1500 * 3] > 200, 'completed blue tile remains beside raw red tile');
  await assert.rejects(f.manager.previewDescriptor(failed.id, 999), /Invalid preview version/);
  assert.match(await f.manager.previewDescriptor(failed.id, 1), /Image/);
  await f.unchanged();
});

test('reviewed style instructions are locked, validated and create separate final-art namespaces', async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision);
  await finished(f.manager);
  await f.manager.start('sample', f.revision, 'classify');
  const classified = await finished(f.manager);
  assert.equal(classified.status, 'succeeded', classified.log);
  assert.deepEqual(classified.completedStages, ['classify']);
  await f.manager.start('sample', f.revision, 'paint');
  const first = await finished(f.manager);
  const path = join(f.manager.paintDirectory(first), 'paint/-1_2.png');
  const bytes = await readFile(path);
  const selectionPath = join(f.root, 'data/derived/sample/paint-selection.json');
  const selected = await readFile(selectionPath);
  assert.equal(JSON.parse(selected.toString()).styleHash, first.styleHash);
  await f.manager.start('sample', f.revision, 'paint', 'draft');
  assert.equal((await finished(f.manager)).status, 'succeeded');
  assert.deepEqual(await readFile(selectionPath), selected, 'drafts never select artwork for export');
  await assert.rejects(f.manager.saveStyle('sample', f.revision, ''), /instructions must/);
  await assert.rejects(f.manager.saveStyle('sample', f.revision, 'x'.repeat(8001)), /instructions must/);
  await assert.rejects(f.manager.saveStyle('sample', f.revision, 'a', 'x'.repeat(4001)), /Suggested local character/);
  await assert.rejects(f.manager.saveStyle('sample', f.revision, 'a', 42), /Suggested local character/);
  await assert.rejects(f.manager.saveStyle('../sample', f.revision, 'a'), /Invalid area/);
  await assert.rejects(f.manager.saveStyle('sample', 'stale', 'a'), /changed on disk/);
  await f.manager.withSaveLock(async () => {
    await assert.rejects(f.manager.saveStyle('sample', f.revision, 'a'), /Another build/);
  });
  const edited = await f.manager.saveStyle('sample', f.revision, first.style!.instructions, 'Stone facades and red tiled roof surfaces; unverified.');
  assert.deepEqual(edited.evidence, first.style!.evidence);
  assert.deepEqual(edited.uncertainties, first.style!.uncertainties);
  assert.deepEqual(edited.geometryConstraints, first.style!.geometryConstraints);
  await f.manager.start('sample', f.revision, 'paint');
  const second = await finished(f.manager);
  assert.equal(second.status, 'succeeded', second.log);
  assert.equal(second.style!.instructions, edited.instructions);
  assert.equal(second.style!.suggestedCharacter, edited.suggestedCharacter);
  assert.notEqual(second.styleHash, first.styleHash);
  assert.notEqual(f.manager.paintDirectory(second), f.manager.paintDirectory(first));
  assert.equal(JSON.parse(await readFile(selectionPath, 'utf8')).styleHash, second.styleHash);
  assert.deepEqual(await readFile(path), bytes, 'style edits never overwrite earlier artwork');
  await f.unchanged();
  f.world.areas.sample.bbox[2] += 0.001;
  await writeFile(join(f.root, 'shared/src/world.json'), JSON.stringify(f.world));
  assert.equal(await f.manager.paintStyle('sample'), null, 'changed input provenance invalidates the cached classification');
});

for (const mode of ['fail-classify', 'bad-style']) test(`classification ${mode} prevents painting and preserves the raw preview`, async t => {
  const f = await fixture(t);
  await f.manager.start('sample', f.revision);
  await finished(f.manager);
  await writeFile(join(f.root, 'order.log'), '');
  await writeFile(join(f.root, 'mode'), mode);
  await f.manager.start('sample', f.revision, 'paint', 'draft');
  const failed = await finished(f.manager);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stage, 'classify');
  assert.equal(await readFile(join(f.root, 'order.log'), 'utf8'), 'classify\n');
  assert.equal(await f.manager.paintStyle('sample'), null);
  assert.ok((await f.manager.preview(failed.id)).length);
  await f.unchanged();
});

test('Skia raw builds capture CPU settings and do not require Chrome; explicit Chrome still validates installation', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, '.env'), 'RENDER_BACKEND=skia\nRENDER_WORKERS=4\nRENDER_CPU_THREADS=2\nCHROME_PATH=/missing/browser\n');
  const job = await f.manager.start('sample', f.revision);
  const input = JSON.parse(await readFile(join(f.manager.jobDirectory(job.id), 'input.json'), 'utf8'));
  assert.deepEqual(input.render, { backend: 'skia', workers: 4, threads: 2 });
  const completed = await finished(f.manager);
  assert.equal(completed.status, 'succeeded');
  const log = completed.log;
  assert.match(log, /"--backend","skia","-j","4","--cpu-threads","2"/);
  await writeFile(join(f.root, '.env'), 'RENDER_BACKEND=chrome\nCHROME_PATH=/missing/browser\n');
  await assert.rejects(f.manager.start('sample', f.revision), /Chrome\/Chromium was not found/);
  await assert.rejects(access(f.manager.lockPath));
});


test('raw builds snapshot reviewed area guidance and account for 3D style compilation usage',async t=>{
  const f=await fixture(t);
  await f.manager.start('sample',f.revision);await finished(f.manager);
  const saved=await f.manager.saveStyle('sample',f.revision,'Detached houses with red pitched roofs.','Warm cream walls.');
  const started=await f.manager.start('sample',f.revision);
  const input=JSON.parse(await readFile(join(f.manager.jobDirectory(started.id),'input.json'),'utf8'));
  assert.deepEqual(input.style,saved);
  const completed=await finished(f.manager);
  assert.equal(completed.status,'succeeded',completed.log);
  assert.match(completed.log,/fixture render.*--style-file/);
  assert.deepEqual(JSON.parse(await readFile(join(f.manager.jobDirectory(started.id),'style.json'),'utf8')),saved);
  assert.deepEqual(completed.codexUsage,{inputTokens:120,cachedInputTokens:0,outputTokens:20});
  await f.unchanged();
});

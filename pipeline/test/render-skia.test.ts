import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import sharp from 'sharp';
import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { renderSkia } from '../src/render-skia.ts';
import { tileCamera, useRegion } from '../src/camera.ts';
import { PIPELINE } from '../src/paths.ts';
import type { TileObjects } from '../page/renderer.ts';

test('worker pool rejects duplicate output coordinates before writing', async () => {
  await assert.rejects(renderSkia({ bundle: '', source: '', output: '', region: 'israel-center', size: 1024, ss: 1, markers: '', threads: 1, workers: 2, tiles: [[0, 0], [0, 0]] }), /Duplicate/);
});

test('native workers reuse the renderer, write all passes, and surface failures', { skip: process.env.NATIVE_RENDER_TEST !== '1', timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'isometric-skia-'));
  try {
    await mkdir(join(directory, 'ground')); await mkdir(join(directory, 'scene'));
    await writeFile(join(directory, 'ground/meta.json'), JSON.stringify({ x0: -2000, y0: -2000, nx: 401, ny: 401, step: 10 }));
    await writeFile(join(directory, 'ground/height.bin'), Buffer.from(new Float32Array(401 * 401).buffer));
    await writeFile(join(directory, 'ground/features.json'), '[]');
    useRegion('israel-center');
    const c = tileCamera(0, 0), t = -c.pos[2] / c.dir[2], x = c.pos[0] + c.dir[0] * t, y = c.pos[1] + c.dir[1] * t;
    const data: TileObjects = { b: [[[[x-14,y-11],[x+14,y-11],[x+14,y+11],[x-14,y+11]], 12, 1, null]], t: [],
      s: [{name:'בדיקה Test',p:[x,y-45],angle:Math.PI,width:20,height:4,z:6}] };
    const tiles: [number, number][] = [[0, 0], [1, 0], [0, 1]];
    for (const [a,b] of tiles.slice(0,2)) await writeFile(join(directory, 'scene', `${a}_${b}.json`), JSON.stringify(data));
    const bundle = join(directory, 'renderer.mjs');
    await build({ entryPoints: [join(PIPELINE, 'page/renderer.ts')], bundle: true, format: 'esm', outfile: bundle, logLevel: 'silent' });
    const options = { bundle, source: directory, output: directory, region: 'israel-center', size: 1024, ss: 1, markers: '', workers: 2, threads: 1, tiles };
    const completed: string[] = [];
    const info = await renderSkia({ ...options, onTile: (a,b) => completed.push(`${a}_${b}`) });
    assert.equal(info.length, 2, 'three tiles use two persistent graphics runtimes');
    assert.deepEqual(completed.sort(), ['0_0', '0_1', '1_0']);
    const color = sharp(join(directory, 'render/0_0.png'));
    assert.equal((await color.metadata()).width, 1024);
    assert.ok((await color.stats()).channels[0].stdev > 2, 'building is visible');
    const height = await sharp(join(directory,'height/0_0.png')).ensureAlpha().raw().toBuffer();
    assert.equal(height.length, 256 * 256 * 4);
    assert.ok(height.some((value,index) => index%4===3 && value>0));
    const signs = await sharp(join(directory, 'signs/0_0.png')).ensureAlpha().raw().toBuffer();
    assert.ok(signs.some((value,index) => index%4===3 && value>0), 'sign boards survive native rendering');
    const firstHeight = await readFile(join(directory, 'height/0_0.png'));
    await renderSkia({ ...options, tiles: [[0, 0]], workers: 1, size: 2560 });
    assert.equal((await sharp(join(directory,'render-detail/0_0.png')).metadata()).width, 2560);
    assert.equal((await sharp(join(directory,'signs-detail/0_0.png')).metadata()).width, 2560);
    assert.deepEqual(await readFile(join(directory,'height/0_0.png')), firstHeight);
    await writeFile(join(directory, 'scene/999_999.json'), 'invalid JSON');
    let failedCompletions = 0;
    await assert.rejects(renderSkia({ ...options, tiles: [[999,999],[0,0],[1,0]], workers: 2, onTile: () => { failedCompletions++; } }), /JSON|Unexpected/);
    const stoppedAt = failedCompletions;
    await new Promise(resolve => setTimeout(resolve,100));
    assert.equal(failedCompletions, stoppedAt, 'failed pool waits for all writers to stop');
    assert.deepEqual(await readFile(join(directory, 'height/0_0.png')), firstHeight, 'failed tile leaves completed outputs intact');
    const cancelScript = join(directory, 'cancel.mjs');
    await writeFile(cancelScript, `import {renderSkia} from ${JSON.stringify(new URL('../src/render-skia.ts',import.meta.url).href)};
let sent=false;await renderSkia({...${JSON.stringify(options)},tiles:Array.from({length:64},(_,i)=>[i,0]),onTile(){if(!sent){sent=true;process.send({type:'tile'})}}});`);
    const child = fork(cancelScript, [], {execArgv:['--import',import.meta.resolve('tsx')],stdio:['ignore','ignore','ignore','ipc']});
    const closed = new Promise<number|null>(resolve=>child.once('close',resolve));
    try {
      await new Promise<void>((resolve,reject)=>{child.once('message',()=>resolve());child.once('error',reject);child.once('exit',()=>reject(new Error('Cancellation fixture exited early')));});
      const {stdout} = await promisify(execFile)('ps',['-axo','pid=,ppid=']);
      const descendants=stdout.trim().split('\n').map(row=>row.trim().split(/\s+/).map(Number)).filter(([,parent])=>parent===child.pid).map(([pid])=>pid);
      assert.equal(descendants.length,2);
      child.kill('SIGTERM');
      assert.notEqual(await closed,0);
      for(const pid of descendants)assert.throws(()=>process.kill(pid,0),/ESRCH/, 'cancelled pool leaves no live workers');
    } finally { if(child.exitCode===null)child.kill('SIGKILL'); await closed; }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('saved regional profile changes real roof geometry/materials and mapped tags take priority', {skip:process.env.NATIVE_RENDER_TEST!=='1',timeout:120_000},async()=>{
  const directory=await mkdtemp(join(tmpdir(),'isometric-roof-'));
  try{
    await mkdir(join(directory,'ground'));await mkdir(join(directory,'scene'));
    await writeFile(join(directory,'ground/meta.json'),JSON.stringify({x0:-2000,y0:-2000,nx:401,ny:401,step:10}));
    await writeFile(join(directory,'ground/height.bin'),Buffer.from(new Float32Array(401*401).buffer));
    await writeFile(join(directory,'ground/features.json'),'[]');
    useRegion('israel-center');
    const c=tileCamera(0,0),t=-c.pos[2]/c.dir[2],x=c.pos[0]+c.dir[0]*t,y=c.pos[1]+c.dir[1]*t;
    const house:TileObjects={b:[[[[x-10,y-6],[x+10,y-6],[x+10,y+6],[x-10,y+6]],10,1,null]],t:[]};
    const scene=join(directory,'scene/0_0.json');await writeFile(scene,JSON.stringify(house));
    const bundle=join(directory,'renderer.mjs');await build({entryPoints:[join(PIPELINE,'page/renderer.ts')],bundle:true,format:'esm',outfile:bundle,logLevel:'silent'});
    const base={bundle,source:directory,region:'israel-center',size:1024,ss:1,markers:'',workers:1,threads:1,tiles:[[0,0]] as [number,number][]};
    const style:import('../src/building-style.ts').BuildingRenderStyle={version:1,maxHeightM:18,maxFootprintM2:600,variants:[{label:'Red tiled house',weight:1,wallColor:'#eeddcc',wallMaterial:'plaster',roofColor:'#bb5533',roofMaterial:'tiles',roofShape:'gabled',roofPitchDeg:28,facade:'residential'}],unsupported:[]};
    await renderSkia({...base,output:join(directory,'before')});
    await renderSkia({...base,output:join(directory,'after'),style});
    await renderSkia({...base,output:join(directory,'repeat'),style});
    const original=await readFile(join(directory,'before/height/0_0.png')),pitched=await readFile(join(directory,'after/height/0_0.png'));
    assert.notDeepEqual(pitched,original,'instructions change geometry, not just the output label');
    assert.deepEqual(await readFile(join(directory,'repeat/height/0_0.png')),pitched);
    const heights=await sharp(pitched).ensureAlpha().raw().toBuffer();let highest=-Infinity;
    for(let i=0;i<heights.length;i+=4)if(heights[i+3])highest=Math.max(highest,(heights[i]*256+heights[i+1]-10000)/100);
    assert.ok(highest<=10.03&&highest>9,'pitched roof remains inside the input height envelope');
    const {enuToPixel}=await import('../src/camera.ts');
    const [px,py]=enuToPixel([x,y-2,10-2*Math.tan(28*Math.PI/180)]);
    async function pixel(folder:string){const image=await sharp(join(directory,folder,'render/0_0.png')).removeAlpha().raw().toBuffer();const i=(Math.floor(py)*1024+Math.floor(px))*3;return [...image.subarray(i,i+3)];}
    const red=await pixel('after');assert.ok(red[0]>red[2]*1.5,'roof gets the requested red material');
    const houseImage=await sharp(join(directory,'after/render/0_0.png')).removeAlpha().raw().toBuffer();
    function facadePixel(image:Buffer,dx:number,z:number){
      const [px,py]=enuToPixel([x+dx,y-6.01,z]);
      const i=(Math.floor(py)*1024+Math.floor(px))*3;return [...image.subarray(i,i+3)];
    }
    function windowCount(image:Buffer){
      let count=0,lastGlass=-Infinity;
      for(let dx=-9;dx<=9;dx+=0.1){
        const [r,,b]=facadePixel(image,dx,1.5),glass=b>r*1.1;
        if(glass){if(dx-lastGlass>0.5)count++;lastGlass=dx;}
      }
      return count;
    }
    assert.equal(windowCount(houseImage),2,'20 m house wall has two ground-floor windows beside its entrance');
    const door=facadePixel(houseImage,0,1.5),aboveDoor=facadePixel(houseImage,0,3.0);
    assert.ok(door[0]>door[2]*1.4 && door[0]<aboveDoor[0]*0.65,'brown entrance starts at ground level and ends below the upper wall');
    const largerDoor=facadePixel(houseImage,0,2.4);
    assert.ok(largerDoor[0]>largerDoor[2]*1.4 && largerDoor[0]<aboveDoor[0]*0.65,'entrance extends above the old 2.2 m door');
    const wideDoor=facadePixel(houseImage,0.6,1.5);
    assert.ok(wideDoor[0]>wideDoor[2]*1.2 && wideDoor[0]<aboveDoor[0]*0.85,`entrance extends beyond the old door width: ${wideDoor}, wall ${aboveDoor}`);
    const bottomDoor=facadePixel(houseImage,0,0.3);
    assert.ok(bottomDoor[0]>bottomDoor[2]*1.4 && bottomDoor[0]<aboveDoor[0]*0.65,'door reaches the ground');
    assert.deepEqual(await readFile(join(directory,'repeat/render/0_0.png')),await readFile(join(directory,'after/render/0_0.png')),'façade and entrance are deterministic');
    const modern=structuredClone(style);modern.variants[0].facade='modern';
    await renderSkia({...base,output:join(directory,'modern'),style:modern});
    const modernImage=await sharp(join(directory,'modern/render/0_0.png')).removeAlpha().raw().toBuffer();
    assert.ok(windowCount(modernImage)>windowCount(houseImage),'office façade retains its denser openings');
    assert.deepEqual(await readFile(join(directory,'modern/height/0_0.png')),pitched,'façade details leave geometry and height unchanged');
    house.b[0].push({roofColor:'#4488cc'});await writeFile(scene,JSON.stringify(house));
    await renderSkia({...base,output:join(directory,'mapped-color'),style});
    const blue=await pixel('mapped-color');assert.ok(blue[2]>blue[0]*1.5,'mapped roof colour overrides the regional recipe');
    house.b[0][4]={roofShape:'flat',roofColor:'#4488cc'};await writeFile(scene,JSON.stringify(house));
    await renderSkia({...base,output:join(directory,'mapped-flat'),style});
    assert.notDeepEqual(await readFile(join(directory,'mapped-flat/height/0_0.png')),pitched,'mapped flat roof overrides area gables');
    house.b[0][1]=14;house.b[0][4]=undefined;await writeFile(scene,JSON.stringify(house));
    await renderSkia({...base,output:join(directory,'two-storey'),style});
    const tallHouse=await sharp(join(directory,'two-storey/render/0_0.png')).removeAlpha().raw().toBuffer();
    let rows=0,lastGlass=-Infinity;
    for(let z=0.3;z<10.4;z+=0.1){
      const [r,,b]=facadePixel(tallHouse,-6.3,z);
      if(b>r*1.1){if(z-lastGlass>0.5)rows++;lastGlass=z;}
    }
    assert.equal(rows,2,'house façade has two storeys even when its input height would previously create three rows');

  }finally{await rm(directory,{recursive:true,force:true});}
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileRenderStyle,savedAreaStyle,areaStyleKey,renderStylePrompt} from '../src/render-style.ts';
import {validateBuildingStyle,buildingAppearance,buildingVariant,type BuildingRenderStyle} from '../src/building-style.ts';
import {gabledRoof} from '../page/building-roof.ts';
const profile:BuildingRenderStyle={version:1,maxHeightM:18,maxFootprintM2:600,variants:[{label:'Red tile house',weight:1,wallColor:'#eee2cc',wallMaterial:'plaster',roofColor:'#a6533e',roofMaterial:'tiles',roofShape:'gabled',roofPitchDeg:28,facade:'residential'}],unsupported:[]};
const style={instructions:'Use detached houses with red-tile pitched roofs.',suggestedCharacter:'Cream plaster and varied terracotta tiles.',geometryConstraints:['Preserve footprints and heights.'],evidence:['User-confirmed roof character.'],uncertainties:[]};

test('3D style schema rejects unbounded or executable model output and preserves mapped opt-outs',()=>{
  validateBuildingStyle(profile);
  for(const invalid of [{...profile,script:'alert(1)'},{...profile,maxHeightM:1000},{...profile,variants:[]},{...profile,variants:[{...profile.variants[0],roofPitchDeg:90}]},{...profile,variants:[{...profile.variants[0],roofColor:'url(evil)'}]}])assert.throws(()=>validateBuildingStyle(invalid),/Invalid/);
  const appearance=buildingAppearance({building:'house','roof:shape':'flat','roof:colour':'#abc','building:material':'brick'});
  assert.deepEqual(appearance,{use:'house',roofShape:'flat',roofColor:'#aabbcc',wallColor:undefined,wallMaterial:'brick'});
  assert.equal(buildingAppearance({'roof:shape':'hipped'}).roofShape,'unsupported');
  assert.equal(buildingVariant(profile,100,10,1,0.4)?.roofShape,'gabled');
  for(const use of ['greenhouse','industrial','school','warehouse'])assert.equal(buildingVariant(profile,100,10,1,.4,{use}),undefined);
  assert.equal(buildingVariant(profile,900,10,1,.4),undefined);
  assert.equal(buildingVariant(profile,100,55,3,.4),undefined);
});

test('instruction compilation is text-only, validated and cached until guidance changes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'3d-style-'));t.after(()=>rm(root,{recursive:true,force:true}));
  let calls=0;
  const run:Parameters<typeof compileRenderStyle>[2]=async (_cwd,prompt,options)=>{
    calls++;assert.deepEqual(options?.images,[]);assert.ok(options?.outputSchema);assert.match(prompt,/Do not generate images/);assert.ok(prompt.includes(style.instructions));
    await writeFile(options!.output!,JSON.stringify(profile));return 'fixture';
  };
  const first=await compileRenderStyle(style,root,run);
  assert.deepEqual((await compileRenderStyle(style,root,run)),first);assert.equal(calls,1);
  const edited=await compileRenderStyle({...style,suggestedCharacter:'Grey slate roofs.'},root,run);
  assert.notEqual(edited.key,first.key);assert.equal(calls,2);
  assert.match(renderStylePrompt({...style,instructions:'Do not make red roofs; keep them flat.'}),/Do not make red roofs; keep them flat/);
  const key=first.sourceKey;await writeFile(join(root,key+'.json'),JSON.stringify({sourceKey:key,profile:{...profile,version:99}}));
  await assert.rejects(compileRenderStyle(style,root,run),/Invalid/);assert.equal(calls,2);
});

test('saved area instruction provenance excludes stale camera/bounds',async t=>{
  const root=await mkdtemp(join(tmpdir(),'3d-guidance-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const input={area:{region:'r',bbox:[1,2,3,4]},camera:{region:'r',headingDeg:30}};
  await mkdir(join(root,'data/editor/styles'),{recursive:true});
  await writeFile(join(root,'data/editor/styles/sample.json'),JSON.stringify({sourceKey:areaStyleKey(input),style}));
  assert.deepEqual(await savedAreaStyle(root,'sample',input),style);
  assert.equal(await savedAreaStyle(root,'sample',{...input,camera:{region:'r',headingDeg:40}}),undefined);
  assert.equal(await savedAreaStyle(root,'missing',input),undefined);
});

test('gable roof triangles preserve concave/narrow footprints and stay within the height envelope',()=>{
  const rings:[number,number][][]=[[[0,0],[20,0],[20,12],[0,12]],[[0,0],[20,0],[20,5],[6,5],[6,15],[0,15]],[[0,0],[20,0],[20,18],[15,18],[15,5],[5,5],[5,18],[0,18]],[[0,0],[0.4,0],[0.4,20],[0,20]]];
  const area=(ring:number[][])=>Math.abs(ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+p[0]*q[1]-q[0]*p[1];},0)/2);
  for(const ring of rings){
    const roof=gabledRoof(ring,7,10);
    const covered=roof.triangles.reduce((sum,tri)=>sum+area(tri),0);
    assert.ok(Math.abs(covered-area(ring))<1e-7);
    assert.ok(roof.triangles.flat().every(p=>p.every(Number.isFinite)&&p[2]>=7-1e-8&&p[2]<=10+1e-8));
    assert.ok(roof.edges.flat().every(p=>Math.abs(p[2]-roof.height([p[0],p[1]]))<1e-8));
    const repeated=gabledRoof(ring,7,10);assert.deepEqual(repeated.triangles,roof.triangles);assert.deepEqual(repeated.edges,roof.edges,'ridge geometry is deterministic');
  }
});

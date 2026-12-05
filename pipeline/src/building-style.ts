/** Bounded appearance data shared by the CLI and browser renderer; never executable model output. */
export type WallMaterial = 'plaster' | 'stone' | 'brick';
export type RoofMaterial = 'plain' | 'tiles' | 'metal';
export type RoofShape = 'flat' | 'gabled';
export interface BuildingVariant {
  label: string; weight: number; wallColor: string; wallMaterial: WallMaterial;
  roofColor: string; roofMaterial: RoofMaterial; roofShape: RoofShape; roofPitchDeg: number;
  facade: 'residential' | 'modern' | 'ribbon';
}
export interface BuildingRenderStyle {
  version: 1; maxHeightM: number; maxFootprintM2: number; variants: BuildingVariant[]; unsupported: string[];
}
export interface BuildingAppearance {
  use?: string; roofShape?: RoofShape | 'unsupported'; roofColor?: string; wallColor?: string;
  roofMaterial?: RoofMaterial; wallMaterial?: WallMaterial;
}
const enums = {wallMaterial:['plaster','stone','brick'],roofMaterial:['plain','tiles','metal'],roofShape:['flat','gabled'],facade:['residential','modern','ribbon']};
const variantProperties = {label:{type:'string'},weight:{type:'number',minimum:0.01,maximum:1},wallColor:{type:'string',pattern:'^#[0-9a-fA-F]{6}$'},wallMaterial:{type:'string',enum:enums.wallMaterial},roofColor:{type:'string',pattern:'^#[0-9a-fA-F]{6}$'},roofMaterial:{type:'string',enum:enums.roofMaterial},roofShape:{type:'string',enum:enums.roofShape},roofPitchDeg:{type:'number',minimum:10,maximum:45},facade:{type:'string',enum:enums.facade}};
export const BUILDING_STYLE_SCHEMA = {type:'object',additionalProperties:false,required:['version','maxHeightM','maxFootprintM2','variants','unsupported'],properties:{
  version:{type:'integer',const:1},maxHeightM:{type:'number',minimum:3,maximum:30},maxFootprintM2:{type:'number',minimum:20,maximum:2000},
  variants:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,required:Object.keys(variantProperties),properties:variantProperties}},
  unsupported:{type:'array',maxItems:20,items:{type:'string',maxLength:300}},
}};
function object(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===keys.length && Object.keys(value).every(key=>keys.includes(key));
}
function number(value: unknown,min:number,max:number){return typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;}
export function validateBuildingStyle(value: unknown): asserts value is BuildingRenderStyle {
  if(!object(value,['version','maxHeightM','maxFootprintM2','variants','unsupported']) || value.version!==1 || !number(value.maxHeightM,3,30) || !number(value.maxFootprintM2,20,2000)
    || !Array.isArray(value.variants) || value.variants.length<1 || value.variants.length>8 || !Array.isArray(value.unsupported) || value.unsupported.length>20
    || !value.unsupported.every(item=>typeof item==='string'&&item.trim()&&item.length<=300)) throw new Error('Invalid 3D building style profile');
  for(const variant of value.variants){
    if(!object(variant,Object.keys(variantProperties)) || typeof variant.label!=='string' || !variant.label.trim() || variant.label.length>80
      || !number(variant.weight,0.01,1) || !number(variant.roofPitchDeg,10,45)
      || ![variant.wallColor,variant.roofColor].every(color=>typeof color==='string'&&/^#[0-9a-f]{6}$/i.test(color))
      || !Object.entries(enums).every(([key,values])=>values.includes(variant[key] as string))) throw new Error('Invalid 3D building variant');
  }
}
const named:Record<string,string>={red:'#ff0000',brown:'#a52a2a',terracotta:'#b86647',white:'#ffffff',cream:'#fff1d0',beige:'#f5f5dc',grey:'#808080',gray:'#808080',black:'#202020',orange:'#e88838',green:'#37804b',blue:'#326fa8',silver:'#c0c0c0'};
function color(value:unknown){if(typeof value!=='string')return;const text=value.trim().toLowerCase();if(/^#[a-f0-9]{6}$/.test(text))return text;if(/^#[a-f0-9]{3}$/.test(text))return '#'+[...text.slice(1)].map(c=>c+c).join('');return named[text];}
export function buildingAppearance(tags:Record<string,unknown>):BuildingAppearance {
  const result:BuildingAppearance={};
  if(typeof tags.building==='string')result.use=tags.building.toLowerCase().slice(0,80);
  if(typeof tags['roof:shape']==='string')result.roofShape=tags['roof:shape']==='flat'?'flat':tags['roof:shape']==='gabled'?'gabled':'unsupported';
  result.roofColor=color(tags['roof:colour']);result.wallColor=color(tags['building:colour']);
  const roof=tags['roof:material'],wall=tags['building:material'];
  if(typeof roof==='string')result.roofMaterial=/^(roof_tiles|tiles|tile)$/.test(roof)?'tiles':/^(metal|steel|tin|zinc|copper|aluminium)$/.test(roof)?'metal':'plain';
  if(typeof wall==='string')result.wallMaterial=/^bricks?$/.test(wall)?'brick':/^(stone|limestone|sandstone)$/.test(wall)?'stone':'plaster';
  return result;
}
export function buildingVariant(profile:BuildingRenderStyle|undefined,area:number,height:number,family:number,random:number,appearance?:BuildingAppearance|null){
  if(!profile || area>profile.maxFootprintM2 || height>profile.maxHeightM || [2,3,4].includes(family)
    || appearance?.use && /^(greenhouse|industrial|warehouse|retail|commercial|school|hospital|church|train_station|shed|garages?)$/.test(appearance.use))return;
  const sum=profile.variants.reduce((total,item)=>total+item.weight,0);let cursor=random*sum;
  for(const item of profile.variants){cursor-=item.weight;if(cursor<=0)return item;}return profile.variants.at(-1);
}

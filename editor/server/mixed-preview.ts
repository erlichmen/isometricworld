import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import type { BuildInput, BuildJob, BuildManager } from './builds.ts';
import { previewPyramid, type PreviewPyramid } from './preview-tiles.ts';
import { paintStyleIdentity } from '../../pipeline/src/paint-style.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const read = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8'));
const optional = async <T>(file: string): Promise<T | null> => {
  try { return await read<T>(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
};
export async function renderIdentity(root: string, area: string) {
  const file = join(root, 'data/derived', area, 'manifest.json');
  return hash(`${await readFile(file, 'utf8')}:${(await stat(file)).mtimeMs}`);
}

export async function mixedPreview(manager: BuildManager, job: BuildJob, input: BuildInput, manifest: { tiles: { x: number; y: number }[]; detail?: { tileSize: number; mpp: number } }) {
  const directory = manager.jobDirectory(job.id), base = join(directory, 'preview-source');
  const detailed = manifest.detail?.tileSize === 2560 && manifest.detail.mpp === 0.1;
  const source = detailed ? 'render-detail' : 'render', tilePixels = detailed ? 2560 : 1024;
  const pyramid = previewPyramid(manifest.tiles, tilePixels, source);
  const derived = join(manager.root, 'data/derived', job.area);
  await mkdir(join(base, source), { recursive: true });
  for (const tile of manifest.tiles) {
    const name = `${tile.x}_${tile.y}.png`, target = join(base, source, name);
    try { await access(target); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const raw = join(derived, 'render', name), elevation = join(derived, 'height', name);
      try {
        const size = await sharp(raw).metadata(), height = await sharp(elevation).metadata();
        if (size.width !== 1024 || size.height !== 1024 || height.width !== 256 || height.height !== 256) throw new Error('Invalid colour or height dimensions');
        await sharp(elevation).raw().toBuffer();
        const file = join(derived, source, name), detail = await sharp(file).metadata();
        if (detail.width !== tilePixels || detail.height !== tilePixels) throw new Error(`Invalid preview render ${name}`);
        await copyFile(file, target, constants.COPYFILE_FICLONE);
      } catch (error) { throw new Error(`Render tile ${name} is missing or corrupt: ${(error as Error).message}`); }
    }
  }
  const style = job.style ?? await manager.paintStyle(job.area, input);
  const styleHash = job.styleHash ?? (style ? hash(paintStyleIdentity(style)) : undefined);
  const key = await renderIdentity(manager.root, job.area), renderTime = (await stat(join(derived, 'manifest.json'))).mtimeMs;
  const painted: Record<string, string> = {}, timestamps = new Map<string, number>();
  let overview: PreviewPyramid['overview'], overviewTime = -Infinity;
  const known = new Set(manifest.tiles.map(t => `${t.x}_${t.y}`));
  async function snapshot(file: string, kind: 'painted' | 'overview') {
    const stamp = await stat(file), name = `${kind}/${hash(`${file}:${stamp.mtimeMs}:${stamp.size}`).slice(0, 24)}.png`;
    await mkdir(join(base, kind), { recursive: true });
    try { await access(join(base, name)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const size = await sharp(file).metadata();
      if (size.width !== 1024 || size.height !== 1024) throw new Error('Invalid painted preview dimensions');
      await copyFile(file, join(base, name), constants.COPYFILE_FICLONE);
    }
    return { name, time: stamp.mtimeMs };
  }
  const ids = await readdir(join(manager.directory, 'jobs'));
  for (const id of ids.filter(id => /^[a-f0-9-]{36}$/.test(id))) {
    const prior = id === job.id ? job : await manager.readJob(id);
    if (prior.area !== job.area || prior.kind !== 'paint' || !styleHash || prior.styleHash !== styleHash) continue;
    const previous = await read<BuildInput>(join(manager.jobDirectory(id), 'input.json'));
    if (!isDeepStrictEqual(previous.area.bbox, input.area.bbox) || !isDeepStrictEqual(previous.camera, input.camera)
      || (previous.renderKey ? previous.renderKey !== key : Date.parse(prior.startedAt) < renderTime)) continue;
    const art = manager.paintDirectory(prior), files = await readdir(join(art, 'paint')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    for (const file of files) {
      const match = /^(-?\d+)_(-?\d+)\.png$/.exec(file);
      if (!match || !known.has(`${Number(match[1])}_${Number(match[2])}`)) continue;
      const tileKey = `${Number(match[1])}_${Number(match[2])}`, saved = await snapshot(join(art, 'paint', file), 'painted');
      if (saved.time >= (timestamps.get(tileKey) ?? -Infinity)) { painted[tileKey] = saved.name; timestamps.set(tileKey, saved.time); }
    }
    if (prior.mode === 'draft' || prior.mode === 'test') {
      const framing = await optional<{ span: number; originX?: number; originY?: number; tile?: { x: number; y: number } }>(join(art, 'framing.json'));
      const file = join(art, 'preview.png');
      if (!framing) continue;
      try {
        const saved = await snapshot(file, prior.mode === 'draft' ? 'overview' : 'painted');
        if (prior.mode === 'test' && framing.tile) {
          const tileKey = `${framing.tile.x}_${framing.tile.y}`;
          if (known.has(tileKey) && saved.time >= (timestamps.get(tileKey) ?? -Infinity)) { painted[tileKey] = saved.name; timestamps.set(tileKey, saved.time); }
        } else if (prior.mode === 'draft' && saved.time >= overviewTime) {
          overview = { file: saved.name, span: framing.span, originX: framing.originX ?? pyramid.minX, originY: framing.originY ?? pyramid.minY }; overviewTime = saved.time;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  }
  return { pyramid: previewPyramid(manifest.tiles, tilePixels, source, { painted, ...(overview ? { overview } : {}) }), sourceKey: key };
}

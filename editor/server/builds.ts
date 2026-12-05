import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import type { Area, World } from '../../shared/src/index.ts';
import { validateWorld } from '../../shared/src/validate.ts';
import { EditorError, rootPath } from './store.ts';
import { validatePaintStyle, type PaintStyle } from '../../pipeline/src/paint-style.ts';
import { previewPyramid, previewDzi, renderPreviewTile, PREVIEW_TILE_SIZE, type PreviewPyramid } from './preview-tiles.ts';
import { mixedPreview, renderIdentity } from './mixed-preview.ts';
import { PreviewDetailLookup, type PreviewDetails } from './preview-details.ts';
import { paintWindows, selectedPaintTiles, type PaintTile, type PaintGrid } from '../../shared/src/paint-tiles.ts';
import type { CodexUsage } from '../../shared/src/codex-usage.ts';
import type { OsmService } from './osm.ts';
import { areaStyleKey } from '../../pipeline/src/render-style.ts';
import { renderSettings } from '../../pipeline/src/render-settings.ts';

export type PaintMode = 'final' | 'draft' | 'test' | 'tiles';
export type BuildStage = 'fetch' | 'ground' | 'scene' | 'render' | 'preview' | 'paint' | 'classify';
export type BuildJob = {
  id: string; area: string; region: string; title: string;
  status: 'running' | 'succeeded' | 'failed' | 'interrupted';
  stage: BuildStage; completedStages: BuildStage[];
  startedAt: string; finishedAt?: string; message?: string;
  log: string; previewUrl?: string; previewDziUrl?: string; credits: string[];
  kind?: 'paint' | 'classify'; mode?: PaintMode; style?: PaintStyle; styleHash?: string;
  refreshOsm?: boolean;
  tiles?: PaintTile[]; previewGrid?: PaintGrid;
  paintEstimate?: { tiles: number; windows: number };
  codexUsage?: CodexUsage;
  progress?: { completed: number; total: number }; previewVersion?: number;
};
export type BuildSnapshot = { active: BuildJob | null; job: BuildJob | null; style?: PaintStyle | null };
export const BUILD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const COPERNICUS_CREDIT = 'Copernicus DEM: © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved';
export type BuildInput = { root: string; revision: string; area: Area; camera: object; chrome: string; loader: string; kind?: 'paint' | 'classify'; mode?: PaintMode; refreshOsm?: boolean; tiles?: PaintTile[]; renderKey?: string; render?: ReturnType<typeof renderSettings>; style?: PaintStyle };
type Lock = { id: string | null; token: string; pid: number; childPid?: number; groupPid?: number };

export async function atomicJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx' }); await rename(temporary, path); }
  finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
export async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, 'utf8')); }
async function optionalJson<T>(path: string): Promise<T | null> {
  try { return await readJson<T>(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export async function readBuildWorld(root: string) {
  const bytes = await readFile(join(root, 'shared/src/world.json'));
  const world: unknown = JSON.parse(bytes.toString()); validateWorld(world);
  return { world, revision: createHash('sha256').update(bytes).digest('hex') };
}
export function buildCamera(world: World, region: string) {
  const r = world.regions[region];
  return { region, origin: r.origin, headingDeg: r.headingDeg, pitchDeg: 45, mpp: 0.25, tile: 1024 };
}
export async function checkManifest(root: string, name: string, input: Pick<BuildInput, 'area' | 'camera'>, required = false) {
  const directory = join(root, 'data/derived', name);
  const manifest = await optionalJson<{ area: string; bbox: unknown; camera: unknown; generation?: unknown; tiles: { x: number; y: number }[]; attributions?: string[]; detail?: { tileSize: number; mpp: number } }>(join(directory, 'manifest.json'));
  if (!manifest) {
    const files = await readdir(join(directory, 'render')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    if (required || files.length) throw new EditorError('Render manifest is missing; cached tiles cannot be safely reused.', 409);
    return null;
  }
  if (manifest.area !== name || !isDeepStrictEqual(manifest.bbox, input.area.bbox) || !isDeepStrictEqual(manifest.camera, input.camera)) {
    throw new EditorError('Existing render bounds or camera differ from this saved area. Use a new area identifier.', 409);
  }
  return manifest;
}
function alive(pid: number | undefined) {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
export function buildGroupAlive(pid: number | undefined) {
  if (process.platform === 'win32' || !pid || !Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(-pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export class BuildManager {
  private details = new PreviewDetailLookup();
  readonly directory: string;
  readonly lockPath: string;
  constructor(readonly root = rootPath) {
    this.directory = join(root, 'data/editor'); this.lockPath = join(this.directory, 'build.lock', 'owner.json');
  }
  jobDirectory(id: string) {
    if (!BUILD_ID.test(id)) throw new EditorError('Invalid build identifier');
    return join(this.directory, 'jobs', id);
  }
  paintDirectory(job: BuildJob) {
    if (job.mode && job.mode !== 'final' || !job.styleHash) return join(this.jobDirectory(job.id), 'art');
    if (!/^[a-f0-9]{64}$/.test(job.styleHash) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(job.area)) throw new EditorError('Invalid painting output');
    return join(this.root, 'data/derived', job.area, 'paint-styles', job.styleHash);
  }
  async readJob(id: string) { return readJson<BuildJob>(join(this.jobDirectory(id), 'job.json')); }
  async writeJob(job: BuildJob) { await atomicJson(join(this.jobDirectory(job.id), 'job.json'), job); }
  private styleKey(input: Pick<BuildInput, 'area' | 'camera'>) {
    return areaStyleKey(input);
  }
  async paintStyle(area: string, input?: Pick<BuildInput, 'area' | 'camera'>): Promise<PaintStyle | null> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area) || area.length > 100) throw new EditorError('Invalid area identifier');
    if (!input) {
      const { world } = await readBuildWorld(this.root);
      if (!Object.hasOwn(world.areas, area)) return null;
      input = { area: world.areas[area], camera: buildCamera(world, world.areas[area].region) };
    }
    const saved = await optionalJson<{ sourceKey: string; style: unknown }>(join(this.directory, 'styles', `${area}.json`));
    if (!saved || saved.sourceKey !== this.styleKey(input)) return null;
    validatePaintStyle(saved.style);
    return saved.style;
  }
  async writePaintStyle(area: string, input: Pick<BuildInput, 'area' | 'camera'>, style: PaintStyle) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area) || area.length > 100) throw new EditorError('Invalid area identifier');
    validatePaintStyle(style);
    await mkdir(join(this.directory, 'styles'), { recursive: true });
    await atomicJson(join(this.directory, 'styles', `${area}.json`), { sourceKey: this.styleKey(input), style });
  }
  async saveStyle(area: unknown, revision: unknown, instructions: unknown, suggestedCharacter?: unknown) {
    if (typeof area !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area) || area.length > 100) throw new EditorError('Invalid area identifier');
    if (typeof instructions !== 'string' || !instructions.trim() || instructions.length > 8000) throw new EditorError('Painting instructions must contain 1–8000 characters');
    if (suggestedCharacter !== undefined && (typeof suggestedCharacter !== 'string' || suggestedCharacter.length > 4000)) throw new EditorError('Suggested local character must be a string of at most 4000 characters');
    return this.withSaveLock(async () => {
      const saved = await readBuildWorld(this.root);
      if (saved.revision !== revision) throw new EditorError('Configuration changed on disk. Reload before saving style.', 409);
      if (!Object.hasOwn(saved.world.areas, area)) throw new EditorError('Unknown saved area');
      const input = { area: saved.world.areas[area], camera: buildCamera(saved.world, saved.world.areas[area].region) };
      await checkManifest(this.root, area, input, true);
      const prior = await this.paintStyle(area, input);
      const style: PaintStyle = { ...prior, instructions: instructions.trim(), evidence: prior?.evidence ?? ['Instructions supplied by the user.'], uncertainties: prior?.uncertainties ?? [],
        ...(suggestedCharacter !== undefined ? { suggestedCharacter: (suggestedCharacter as string).trim() } : {}) };
      await this.writePaintStyle(area, input, style);
      return style;
    });
  }
  async release(token: string) {
    const lock = await optionalJson<Lock>(this.lockPath);
    if (lock?.token !== token) return;
    // Only the caller that removes this token may release the directory.
    try { await unlink(join(this.directory, 'build.lock', token)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    await unlink(this.lockPath);
    await rmdir(join(this.directory, 'build.lock')).catch(error => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; });
  }
  private async active(): Promise<BuildJob | null> {
    const lock = await optionalJson<Lock>(this.lockPath);
    if (!lock) return null;
    if (!lock.id) {
      if (!alive(lock.pid) && !alive(lock.childPid) && !buildGroupAlive(lock.childPid) && !buildGroupAlive(lock.groupPid)) await this.release(lock.token);
      return null;
    }
    const job = await optionalJson<BuildJob>(join(this.jobDirectory(lock.id), 'job.json'));
    if (alive(lock.pid)) return job;
    if (job?.status === 'running') {
      job.status = 'interrupted'; job.finishedAt = new Date().toISOString();
      job.message = 'Build worker stopped. Retry the build.';
      await this.writeJob(job);
    }
    // A stage can outlive its worker; retain ownership until that process exits.
    if (alive(lock.childPid) || buildGroupAlive(lock.childPid) || buildGroupAlive(lock.groupPid)) {
      if (job) job.message = 'Build worker stopped; its pipeline stage is still running. Retry after it exits.';
      return job;
    }
    await this.release(lock.token);
    return null;
  }
  private async acquire(id: string | null) {
    await mkdir(join(this.directory, 'jobs'), { recursive: true });
    await this.active();
    const lock: Lock = { id, token: randomUUID(), pid: process.pid };
    const temporary = join(this.directory, `.lock-${lock.token}`);
    await mkdir(temporary);
    try {
      await writeFile(join(temporary, 'owner.json'), JSON.stringify(lock));
      await writeFile(join(temporary, lock.token), '');
      await rename(temporary, join(this.directory, 'build.lock'));
    } catch (error) {
      if (['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new EditorError('Another build or configuration save is active. Wait for it to finish.', 409);
      throw error;
    } finally { await rm(temporary, { recursive: true, force: true }); }
    return lock;
  }
  async acquirePublicationLock() { return this.acquire(null); }
  async withSaveLock<T>(save: () => Promise<T>): Promise<T> {
    const lock = await this.acquire(null);
    try { return await save(); } finally { await this.release(lock.token); }
  }
  private async publicJob(job: BuildJob | null) {
    if (!job) return null;
    const path = join(this.jobDirectory(job.id), 'output.log');
    let log = '';
    try {
      const file = await open(path, 'r');
      try { const size = (await file.stat()).size; const buffer = Buffer.alloc(Math.min(size, 64 * 1024)); await file.read(buffer, 0, buffer.length, Math.max(0, size - buffer.length)); log = buffer.toString(); }
      finally { await file.close(); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const tiles = job.previewGrid?.tiles ?? (job.previewUrl ? (await optionalJson<{ tiles: PaintTile[] }>(join(this.root, 'data/derived', job.area, 'manifest.json')))?.tiles : undefined);
    return { ...job, log, ...(tiles ? { paintEstimate: { tiles: tiles.length, windows: paintWindows(tiles).length } } : {}) };
  }
  async snapshot(area?: string): Promise<BuildSnapshot> {
    if (area !== undefined && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area) || area.length > 100)) throw new EditorError('Invalid area identifier');
    let active = await this.active();
    let job: BuildJob | null = null;
    if (area) {
      const ids = await readdir(join(this.directory, 'jobs')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      for (const id of ids.filter(id => BUILD_ID.test(id))) {
        let candidate = await this.readJob(id);
        if (candidate.status === 'running' && candidate.id !== active?.id) {
          // A build may have started after this polling request began.
          active = await this.active();
          candidate = await this.readJob(id);
          if (candidate.status === 'running' && candidate.id !== active?.id) {
            candidate = { ...candidate, status: 'interrupted', finishedAt: new Date().toISOString(), message: 'Build worker stopped. Retry the build.' };
            await this.writeJob(candidate);
          }
        }
        if (candidate.area === area && (!job || candidate.startedAt > job.startedAt)) job = candidate;
      }
    }
    return { active: await this.publicJob(active), job: await this.publicJob(job), ...(area ? { style: await this.paintStyle(area) } : {}) };
  }
  private async checkRawCache(area: string, input: BuildInput, hasManifest: boolean) {
    if (hasManifest) return;
    const source = await optionalJson<Pick<BuildInput, 'area' | 'camera'>>(join(this.root, 'data/raw', area, 'osm-source.json'));
    if (source?.area && isDeepStrictEqual(source.area.bbox, input.area.bbox) && isDeepStrictEqual(source.camera, input.camera)) return;
    const raw = await readdir(join(this.root, 'data/raw', area)).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    if (!raw.length) return;
    const ids = await readdir(join(this.directory, 'jobs'));
    let prior: BuildJob | undefined;
    for (const id of ids.filter(id => BUILD_ID.test(id))) {
      const job = await this.readJob(id);
      if (job.area === area && (!prior || job.startedAt > prior.startedAt)) prior = job;
    }
    const previous = prior ? await readJson<BuildInput>(join(this.jobDirectory(prior.id), 'input.json')) : null;
    if (!previous || !isDeepStrictEqual(previous.area.bbox, input.area.bbox) || !isDeepStrictEqual(previous.camera, input.camera)) {
      throw new EditorError('Cached raw data has different or unverified bounds/camera. Use a new area identifier.', 409);
    }
  }
  async loadOsm(area: unknown, revision: unknown, osm: Pick<OsmService, 'load'>) {
    if (typeof area !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area) || area.length > 100) throw new EditorError('Invalid area identifier');
    if (typeof revision !== 'string') throw new EditorError('revision must be a string');
    return this.withSaveLock(async () => {
      const saved = await readBuildWorld(this.root);
      if (saved.revision !== revision) throw new EditorError('Configuration changed on disk. Reload before loading OSM.', 409);
      if (!Object.hasOwn(saved.world.areas, area)) throw new EditorError('Unknown saved area');
      const config = saved.world.areas[area], region = saved.world.regions[config.region];
      if (config.bbox[2] - config.bbox[0] > 0.05 || config.bbox[3] - config.bbox[1] > 0.05) throw new EditorError('OSM inspection is limited to 0.05° in each direction. Select a smaller area.');
      const input: BuildInput = { root: this.root, revision, area: config, camera: buildCamera(saved.world, config.region), chrome: '', loader: '' };
      const manifest = await checkManifest(this.root, area, input);
      await this.checkRawCache(area, input, !!manifest);
      const directory = join(this.root, 'data/raw', area);
      await mkdir(directory, { recursive: true });
      // Record verified provenance before downloading so an interrupted load can resume or build safely.
      await atomicJson(join(directory, 'osm-source.json'), { area: config, camera: input.camera });
      return osm.load(area, config, region);
    });
  }
  async start(area: unknown, revision: unknown, kind?: 'paint' | 'classify', mode: PaintMode = 'final', refreshOsm = false, tiles?: unknown): Promise<BuildJob> {
    if (typeof area !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area) || area.length > 100) throw new EditorError('Invalid area identifier');
    if (typeof revision !== 'string') throw new EditorError('revision must be a string');
    if (!['final', 'draft', 'tiles'].includes(mode)) throw new EditorError('Invalid painting mode');
    if (mode === 'tiles' && kind !== 'paint' || mode !== 'tiles' && tiles !== undefined) throw new EditorError('Tile selection requires selected-tile painting mode');
    const id = randomUUID(), lock = await this.acquire(id);
    let job: BuildJob | undefined;
    try {
      const saved = await readBuildWorld(this.root);
      if (saved.revision !== revision) throw new EditorError('Configuration changed on disk. Reload before building.', 409);
      if (!Object.hasOwn(saved.world.areas, area)) throw new EditorError('Unknown saved area');
      const config = saved.world.areas[area], region = saved.world.regions[config.region];
      if (config.bbox[2] - config.bbox[0] > 0.25 || config.bbox[3] - config.bbox[1] > 0.25) throw new EditorError('Build areas must be no wider or taller than 0.25 degrees.');
      let env: Record<string, string | undefined> = {};
      try { env = parseEnv(await readFile(join(this.root, '.env'), 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const render = kind ? undefined : renderSettings({}, { ...env, ...process.env });
      let chrome: string | undefined = process.env.CHROME_PATH ?? env.CHROME_PATH;
      const candidates = chrome ? [chrome] : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
      chrome = undefined;
      if (render?.backend === 'chrome') for (const candidate of candidates) { try { await access(candidate, constants.X_OK); chrome = candidate; break; } catch { /* Try the next installed browser. */ } }
      if (!chrome && render?.backend === 'chrome') throw new EditorError('Chrome/Chromium was not found. Set CHROME_PATH before building.');
      const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
      await access(fileURLToPath(loader), constants.R_OK);
      const scripts = kind === 'classify' ? ['classify'] : kind === 'paint' ? ['classify', mode === 'final' ? 'paint' : 'paint-preview'] : ['fetch', 'ground', 'scene', 'render'];
      for (const stage of scripts) await access(join(this.root, 'pipeline/src', `${stage}.ts`), constants.R_OK);
      const input: BuildInput = { root: this.root, revision, area: config, camera: buildCamera(saved.world, config.region), chrome: chrome ?? '', loader, kind, ...(render ? { render } : {}), ...(kind === 'paint' ? { mode } : {}), ...(refreshOsm ? { refreshOsm } : {}) };
      if (!kind) { const style = await this.paintStyle(area, input); if (style) input.style = style; }
      const manifest = await checkManifest(this.root, area, input, !!kind);
      if (manifest) input.renderKey = await renderIdentity(this.root, area);
      if (mode === 'tiles') {
        try { input.tiles = selectedPaintTiles(tiles, manifest!.tiles); }
        catch (error) { throw new EditorError((error as Error).message); }
      }
      await this.checkRawCache(area, input, !!manifest);
      job = { id, area, region: config.region, title: config.title, kind, ...(kind === 'paint' ? { mode } : {}), ...(refreshOsm ? { refreshOsm } : {}), status: 'running', stage: kind ? 'classify' : 'fetch', completedStages: [], startedAt: new Date().toISOString(), log: '', credits: [...new Set([...region.credits, COPERNICUS_CREDIT, ...(kind === 'paint' ? ['Painted with AI'] : [])])] };
      const directory = this.jobDirectory(id);
      if (input.tiles) job.tiles = input.tiles;
      await mkdir(directory);
      await writeFile(join(directory, 'input.json'), JSON.stringify(input, null, 2), { flag: 'wx' });
      if (input.tiles) await atomicJson(join(directory, 'tiles.json'), input.tiles);
      await this.writeJob(job);
      const log = await open(join(directory, 'output.log'), 'a');
      let child;
      try {
        child = spawn(process.execPath, ['--import', loader, fileURLToPath(new URL('./build-worker.ts', import.meta.url)), this.root, id], { cwd: this.root, detached: true, stdio: ['ignore', log.fd, log.fd], env: { ...process.env, CHROME_PATH: chrome } });
        await new Promise<void>((resolve, reject) => { child!.once('spawn', resolve); child!.once('error', reject); });
      } finally { await log.close(); }
      child.unref();
      lock.pid = child.pid!;
      lock.groupPid = child.pid!;
      await atomicJson(this.lockPath, lock);
      await writeFile(join(directory, 'ready'), '');
      return job;
    } catch (error) {
      if (job) await this.writeJob({ ...job, status: 'failed', finishedAt: new Date().toISOString(), message: error instanceof Error ? error.message : 'Unable to start build' });
      await this.release(lock.token); throw error;
    }
  }
  async preview(id: string): Promise<Buffer> {
    if (!BUILD_ID.test(id)) throw new EditorError('Invalid build identifier');
    const job = await optionalJson<BuildJob>(join(this.jobDirectory(id), 'job.json'));
    if (!job?.previewUrl) throw new EditorError('A completed preview was not found.', 404);
    return readFile(join(this.jobDirectory(id), 'preview.webp'));
  }
  async previewDetails(id: string, x: number, y: number, sourceKey: string): Promise<PreviewDetails | null> {
    if (!BUILD_ID.test(id) || ![x, y].every(v => Number.isFinite(v) && Math.abs(v) <= 1024 * 10000000) || !/^[a-f0-9]{64}$/.test(sourceKey)) throw new EditorError('Invalid preview details request');
    const job = await this.readJob(id);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(job.area) || job.area.length > 100) throw new EditorError('Invalid saved area');
    const input = await readJson<BuildInput>(join(this.jobDirectory(id), 'input.json'));
    const { world } = await readBuildWorld(this.root), area = world.areas[job.area];
    if (!area || job.region !== area.region || !isDeepStrictEqual(area.bbox, input.area.bbox) || area.region !== input.area.region || !isDeepStrictEqual(buildCamera(world, area.region), input.camera)) throw new EditorError('Preview geometry changed. Reload the preview.', 409);
    const manifest = (await checkManifest(this.root, job.area, input, true))!;
    const coverage = await optionalJson<unknown>(join(this.root, 'data/raw', job.area, 'coverage.json'));
    if (coverage && !isDeepStrictEqual(coverage, manifest.generation)) throw new EditorError('Downloaded source coverage changed. Rebuild the preview.', 409);
    if (sourceKey !== await renderIdentity(this.root, job.area)
      || job.kind && input.renderKey && input.renderKey !== sourceKey
      || job.previewGrid?.sourceKey && job.previewGrid.sourceKey !== sourceKey) throw new EditorError('Preview source changed. Reload the preview.', 409);
    previewPyramid(manifest.tiles, 1024, 'render');
    if (!manifest.tiles.some(t => t.x === Math.floor(x / 1024) && t.y === Math.floor(y / 1024))) return null;
    const renderTime = (await stat(join(this.root, 'data/derived', job.area, 'manifest.json'))).mtimeMs;
    const details = await this.details.lookup(this.root, job.area, area.region, world.regions[area.region], x, y, renderTime);
    if (sourceKey !== await renderIdentity(this.root, job.area)) throw new EditorError('Preview source changed. Reload the preview.', 409);
    return details;
  }
  async selectionPreview(id: string) {
    const job = await this.readJob(id);
    if (job.previewGrid && job.previewDziUrl) return { grid: job.previewGrid, tileSource: job.previewDziUrl };
    if (!job.previewUrl) throw new EditorError('Build a raw preview before selecting tiles', 409);
    const input = await readJson<BuildInput>(join(this.jobDirectory(id), 'input.json'));
    const manifest = (await checkManifest(this.root, job.area, input, true))!;
    const { pyramid: p, sourceKey } = await mixedPreview(this, job, input, manifest);
    const version = Date.now();
    // Separate snapshots leave a legacy running worker's durable job record untouched.
    await atomicJson(join(this.jobDirectory(id), `selection-tiles-${version}.json`), p);
    return { grid: { tiles: p.tiles, minX: p.minX, minY: p.minY, tilePixels: p.tilePixels, sourceKey }, tileSource: `/api/editor/builds/${id}/selection-v${version}.dzi` };
  }
  private async previewIndex(id: string, version?: number, selection = false) {
    const directory = this.jobDirectory(id), job = await optionalJson<BuildJob>(join(directory, 'job.json'));
    if (!job || !(selection ? job.previewUrl : job.previewDziUrl) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(job.area)) throw new EditorError('A tiled preview was not found.', 404);
    if (selection && version === undefined || version !== undefined && (!Number.isSafeInteger(version) || version < 1 || !selection && version > (job.previewVersion ?? 0))) throw new EditorError('Invalid preview version');
    const stored = await optionalJson<PreviewPyramid>(join(directory, selection ? `selection-tiles-${version}.json` : version === undefined ? 'preview-tiles.json' : `preview-tiles-${version}.json`));
    if (!stored) throw new EditorError('A tiled preview was not found.', 404);
    return { job, directory, pyramid: previewPyramid(stored.tiles, stored.tilePixels, stored.source, { painted: stored.painted, overview: stored.overview }) };
  }
  async previewDescriptor(id: string, version?: number, selection = false) { return previewDzi((await this.previewIndex(id, version, selection)).pyramid); }
  async previewTile(id: string, level: number, column: number, row: number, version?: number, selection = false) {
    const { directory, pyramid, job } = await this.previewIndex(id, version, selection);
    // Validate before constructing a cache path, including requests for already-cached tiles.
    const scale = 2 ** (pyramid.maxLevel - level);
    if (![level, column, row].every(Number.isSafeInteger) || level < 0 || level > pyramid.maxLevel || column < 0 || row < 0
      || column * PREVIEW_TILE_SIZE >= Math.ceil(pyramid.width / scale) || row * PREVIEW_TILE_SIZE >= Math.ceil(pyramid.height / scale)) throw new EditorError('Invalid preview tile');
    const cache = join(directory, `${selection ? 'selection' : 'preview'}_files_${version ?? job.previewVersion ?? 0}`, String(level)), path = join(cache, `${column}_${row}.webp`);
    try { return await readFile(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const bytes = await renderPreviewTile(join(directory, 'preview-source'), pyramid, level, column, row);
    await mkdir(cache, { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, bytes, { flag: 'wx' }); await rename(temporary, path); }
    finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    return bytes;
  }
}

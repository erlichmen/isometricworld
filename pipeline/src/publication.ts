import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { copyFile, cp, lstat, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { World } from '../../shared/src/index.ts';
import { atomicJson, buildCamera, BuildManager, checkManifest, readBuildWorld, type BuildInput, type BuildJob } from '../../editor/server/builds.ts';
import { mixedPreview } from '../../editor/server/mixed-preview.ts';
import { selectedPaintDirectory } from './paint-output.ts';
import { exportStaticMap } from './export.ts';
import { isPublicRouteSlug, publicReleaseKey, type RegionPointer } from '../../shared/src/release-protocol.ts';
import { createR2Transport, publicSiteOrigin, publishRegionRelease, type R2Transport } from './publication-r2.ts';

export type Publication = {
  id: string; region: string; directory: string; revision: string;
  areas: string[]; excluded: string[]; coverage: { painted: number; draft: number; raw: number };
  files: number; bytes: number; path: string; url?: string;
};
type Archived = Publication & { format?: 'r2-region-v1'; base?: string | null; integrity: Record<string, string>; sourceRevision: string };
function publicInfo({ format: _format, base: _base, integrity: _integrity, sourceRevision: _sourceRevision, ...publication }: Archived): Publication { return publication; }
type Runner = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; log: (message: string) => void }) => Promise<string>;
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const archive = (root: string) => join(resolve(root), 'data/publications');
function directory(root: string, id: string) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid publication identifier');
  return join(archive(root), 'releases', id);
}
async function json<T>(file: string): Promise<T> { return JSON.parse(await readFile(file, 'utf8')); }
async function current(root: string, region?: string): Promise<string | null> {
  try { const value = await json<{ id: string }>(join(archive(root), ...(region ? ['regions', region] : []), 'current.json')); directory(root, value.id); return value.id; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
async function inventory(base: string) {
  if ((await lstat(base)).isSymbolicLink()) throw new Error('Publication contains a symbolic link: ' + base);
  const integrity: Record<string, string> = {}; let bytes = 0, files = 0;
  async function walk(relative: string) {
    for (const entry of (await readdir(join(base, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = join(relative, entry.name), file = join(base, name), info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error(`Publication contains a symbolic link: ${name}`);
      if (info.isDirectory()) await walk(name);
      else if (info.isFile()) {
        integrity[name] = digest(await readFile(file)); bytes += info.size;
        files++;
      } else throw new Error(`Invalid publication asset: ${name}`);
    }
  }
  await walk(''); return { integrity, files, bytes };
}
async function releaseInventory(base: string, id: string) {
  const result = { integrity: {} as Record<string, string>, files: 0, bytes: 0 };
  for (const folder of ['site', 'regions']) {
    const assets = await inventory(join(base, folder));
    for (const [name, hash] of Object.entries(assets.integrity)) {
      if (folder === 'site' && ['_headers', '_redirects'].includes(name)) continue;
      const relative = `${folder}/${name}`;
      if (!publicReleaseKey(`/releases/${id}/${relative}`)) throw new Error(`Unsupported public release asset: ${relative}`);
      result.integrity[relative] = hash;
      result.files++; result.bytes += (await stat(join(base, relative))).size;
    }
  }
  return result;
}
async function validateAssets(publication: Archived) {
  const assets = await releaseInventory(publication.directory, publication.id);
  const integrity = { ...assets.integrity, 'world.json': digest(await readFile(join(publication.directory, 'world.json'))) };
  if (JSON.stringify(integrity) !== JSON.stringify(publication.integrity) || assets.files !== publication.files || assets.bytes !== publication.bytes) throw new Error('Prepared publication assets changed; prepare again');
}
// shortcut: source freshness uses size/mtime; hash sources if external tools preserve both while editing.
async function sourceRevision(root: string, areas: string[], region: string) {
  const stamps: string[] = [];
  async function walk(file: string) {
    try {
      const info = await lstat(file);
      if (info.isDirectory()) { for (const name of (await readdir(file)).sort()) await walk(join(file, name)); }
      else stamps.push(`${file}:${info.size}:${info.mtimeMs}`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; stamps.push(`${file}:missing`); }
  }
  for (const area of areas) {
    await walk(join(root, 'data/derived', area));
    await walk(join(root, 'data/raw', area, 'roads.json'));
    await walk(join(root, 'data/editor/styles', `${area}.json`));
  }
  await walk(join(root, 'data/raw/boundaries', `${region}.json`));
  const manager = new BuildManager(root);
  for (const id of (await readdir(join(manager.directory, 'jobs'))).sort().filter(id => uuid.test(id))) {
    const job = await manager.readJob(id);
    if (job.kind === 'paint' && areas.includes(job.area)) await walk(manager.jobDirectory(id));
  }
  return digest(stamps.join('\n'));
}
const run: Runner = (command, args, options) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { const text = bytes.toString(); output += text; options.log(text.trimEnd()); });
  child.once('error', reject); child.once('close', code => code === 0 ? resolve(output) : reject(new Error(`${command} exited with ${code}`)));
});

/** Inject subprocesses only in tests; production uses the fixed build and Wrangler commands below. */
export function createPublicationService(dependencies: { run?: Runner; transport?: R2Transport; origin?: string } = {}) {
  const execute = dependencies.run ?? run;
  async function readPublication(root: string, id: string): Promise<Publication> {
    const base = directory(root, id), publication = await json<Archived>(join(base, 'publication.json'));
    if (publication.id !== id || publication.directory !== base || !slug.test(publication.region) || publication.path !== `/${publication.region}`) throw new Error('Invalid publication metadata');
    const deployed = await current(root, publication.format ? publication.region : undefined);
    if (deployed === id) {
      const state = await json<{ url?: string }>(join(archive(root), ...(publication.format ? ['regions', publication.region] : []), 'current.json')); return { ...publicInfo(publication), ...(state.url ? { url: state.url } : {}) };
    }
    return publicInfo(publication);
  }
  async function preparePublication(root: string, region: string, log: (message: string) => void = () => {}): Promise<Publication> {
    root = resolve(root);
    if (typeof region !== 'string' || !isPublicRouteSlug(region) || region.length > 100) throw new Error('Invalid region identifier');
    const saved = await readBuildWorld(root);
    if (!Object.hasOwn(saved.world.regions, region)) throw new Error('Unknown saved region');
    const id = randomUUID(), base = directory(root, id);
    await mkdir(base, { recursive: true });
    const world: World = { regions: {}, cities: {}, areas: {}, defaultCity: '' };
    world.regions[region] = saved.world.regions[region];
    const manager = new BuildManager(root), sources: Record<string, string> = {}, priorities: Record<string, number> = {}, chosen = new Map<string, number>(), areas: string[] = [], excluded: string[] = [];
    const coverage = { painted: 0, draft: 0, raw: 0 };
    await mkdir(join(manager.directory, 'jobs'), { recursive: true });
    const sourceAreas = Object.keys(saved.world.areas).filter(name => saved.world.areas[name].region === region);
    const initialSources = await sourceRevision(root, sourceAreas, region);
    for (const [name, area] of Object.entries(saved.world.areas)) {
      if (area.region !== region) continue;
      const input: BuildInput = { root, revision: saved.revision, area, camera: buildCamera(saved.world, region), chrome: '', loader: '' };
      const manifest = await checkManifest(root, name, input);
      if (!manifest) { excluded.push(name); log(`Excluded ${name}: no completed render`); continue; }
      const job: BuildJob = { id: randomUUID(), area: name, region, title: area.title, status: 'succeeded', stage: 'preview', completedStages: [], startedAt: new Date().toISOString(), log: '', credits: [] };
      // Keep source snapshots with this immutable candidate rather than in a mutable editor job.
      const snapshots = Object.create(manager) as BuildManager;
      snapshots.jobDirectory = (jobId: string) => jobId === job.id ? join(base, 'sources', name) : manager.jobDirectory(jobId);
      const { pyramid } = await mixedPreview(snapshots, job, input, { ...manifest, detail: undefined });
      const source = join(base, 'sources', name, 'preview-source'), mixed = join(base, 'mixed', name, 'paint');
      await mkdir(mixed, { recursive: true });
      const selected = await manager.paintStyle(name, input) ? undefined : selectedPaintDirectory(join(root, 'data/derived', name), manifest);
      for (const tile of pyramid.tiles) {
        const key = `${tile.x}_${tile.y}`, target = join(mixed, `${key}.png`);
        let art = pyramid.painted?.[key];
        // Legacy/final selections remain valid under the checked render geometry.
        if (!art && selected) {
          try { await stat(join(selected, `${key}.png`)); art = join(selected, `${key}.png`); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
        if (art) {
          const file = art.startsWith('/') ? art : join(source, art), size = await sharp(file).metadata();
          if (size.width !== 1024 || size.height !== 1024) throw new Error(`Invalid painted tile dimensions: ${key}`);
          await sharp(file).png().toFile(target); priorities[target] = 2;
        }
        else {
          const overview = pyramid.overview;
          if (overview && tile.x >= overview.originX && tile.y >= overview.originY && tile.x < overview.originX + overview.span && tile.y < overview.originY + overview.span) {
            const left = Math.floor((tile.x - overview.originX) * 1024 / overview.span), top = Math.floor((tile.y - overview.originY) * 1024 / overview.span);
            const right = Math.ceil((tile.x - overview.originX + 1) * 1024 / overview.span), bottom = Math.ceil((tile.y - overview.originY + 1) * 1024 / overview.span);
            await sharp(join(source, overview.file)).extract({ left, top, width: right - left, height: bottom - top }).resize(1024, 1024).png().toFile(target); priorities[target] = 1;
          } else { await copyFile(join(source, 'render', `${key}.png`), target); priorities[target] = 0; }
        }
        chosen.set(key, Math.max(chosen.get(key) ?? -1, priorities[target]));
      }
      sources[name] = mixed; areas.push(name); world.areas[name] = area; log(`Snapshotted ${name}: ${pyramid.tiles.length} mixed tiles`);
    }
    for (const priority of chosen.values()) coverage[priority === 2 ? 'painted' : priority === 1 ? 'draft' : 'raw']++;
    if (!areas.length) throw new Error('Region has no completed render areas to publish');
    for (const [name, city] of Object.entries(saved.world.cities)) {
      if (city.region !== region || !areas.some(area => {
        const [south, west, north, east] = saved.world.areas[area].bbox;
        return city.center[0] >= south && city.center[0] <= north && city.center[1] >= west && city.center[1] <= east;
      })) continue;
      if (world.cities[name] && world.cities[name].region !== region) throw new Error(`City route ${name} belongs to another published region`);
      world.cities[name] = city;
    }
    for (const [name, city] of Object.entries(world.cities)) if (world.regions[name] && name !== city.region) throw new Error(`City route ${name} collides with a published region`);
    world.defaultCity = Object.hasOwn(world.cities, saved.world.defaultCity) ? saved.world.defaultCity : Object.keys(world.cities)[0] ?? '';
    await writeFile(join(base, 'world.json'), JSON.stringify(world, null, 2));
    log(`Exporting map pyramid for ${region}`);
    await exportStaticMap({ root, world, region, areas, directory: join(base, 'regions', region), sources, priorities });
    log('Building public viewer');
    await execute('npm', ['run', 'build'], { cwd: root, env: { ...process.env, SHARED_WORKER_BUILD: '', STATIC_PUBLICATION_DIR: base, PUBLICATION_RELEASE_ID: id }, log });
    await cp(join(root, 'web/dist'), join(base, 'site'), { recursive: true });
    const assets = await releaseInventory(base, id);
    if (initialSources !== await sourceRevision(root, sourceAreas, region)) throw new Error('Render or painting sources changed during preparation; retry');
    const publication: Archived = { id, region, directory: base, revision: saved.revision, areas, excluded, coverage, files: assets.files, bytes: assets.bytes, path: `/${region}`, format: 'r2-region-v1', sourceRevision: initialSources, integrity: { ...assets.integrity, 'world.json': digest(await readFile(join(base, 'world.json'))) } };
    await atomicJson(join(base, 'publication.json'), publication);
    log(`Prepared ${id}: ${assets.files} files, ${(assets.bytes / 1e6).toFixed(1)} MB`);
    return publicInfo(publication);
  }
  async function deployPublication(root: string, id: string, log: (message: string) => void = () => {}): Promise<Publication> {
    root = resolve(root);
    await readPublication(root, id);
    const publication = await json<Archived>(join(directory(root, id), 'publication.json'));
    if (publication.format !== 'r2-region-v1') throw new Error('Legacy static publication cannot be published to R2; prepare again');
    const saved = await readBuildWorld(root);
    if (saved.revision !== publication.revision) throw new Error('Configuration changed after preparation; prepare again');
    if (await sourceRevision(root, Object.keys(saved.world.areas).filter(name => saved.world.areas[name].region === publication.region), publication.region) !== publication.sourceRevision) throw new Error('Render or painting sources changed after preparation; prepare again');
    await validateAssets(publication);
    const world = await json<World>(join(publication.directory, 'world.json'));
    const routes = [...new Set([publication.region, ...Object.keys(world.cities)])];
    const pointer: RegionPointer = { version: 1, region: publication.region, id, routes, home: routes.includes(world.defaultCity) ? world.defaultCity : publication.region };
    await mkdir(join(archive(root), 'regions', publication.region), { recursive: true });
    const connection = dependencies.transport ? { transport: dependencies.transport, origin: dependencies.origin } : await createR2Transport(root, execute, log);
    if (!connection.origin) throw new Error('A public site origin is required before uploading');
    const origin = publicSiteOrigin(connection.origin);
    await publishRegionRelease(connection.transport, pointer, publication.directory, Object.keys(publication.integrity).filter(key => key !== 'world.json'), log);
    const url = `${origin}${publication.path}`;
    await atomicJson(join(archive(root), 'regions', publication.region, 'current.json'), { id, url });
    log(`Published ${url}`);
    return { ...publicInfo(publication), url };
  }
  return { preparePublication, deployPublication, readPublication };
}
const service = createPublicationService();
export const { preparePublication, deployPublication, readPublication } = service;

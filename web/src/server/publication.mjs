import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = import.meta.env?.PUBLICATION_PROJECT_ROOT ?? fileURLToPath(new URL('../../../', import.meta.url));
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Select a prepared candidate, or the last deployed archive for unconfigured local development. */
export function publicationDirectory(env = process.env, base = root) {
  if (env.SHARED_WORKER_BUILD === '1') return undefined;
  if (env.STATIC_PUBLICATION_DIR) {
    if (!isAbsolute(env.STATIC_PUBLICATION_DIR)) throw new Error('STATIC_PUBLICATION_DIR must be absolute');
    return env.STATIC_PUBLICATION_DIR;
  }
  const current = join(base, 'data/publications/current.json');
  if (!env.TILES_ORIGIN && existsSync(current)) {
    const { id } = read(current);
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Invalid current publication id');
    return join(base, 'data/publications/releases', id);
  }
  return undefined;
}

/** Server-only snapshot: never import this module into browser code. */
export function loadPublication(directory = publicationDirectory(), base = root) {
  /** @type {import('../../../shared/src/index.ts').World} */
  const world = read(join(directory ?? join(base, 'shared/src'), 'world.json'));
  const regions = Object.keys(world.regions).filter(id => !directory || existsSync(join(directory, 'regions', id, 'data/world.json')));
  /** @type {Array<{slug: string; region: string; title: string; city?: import('../../../shared/src/index.ts').City}>} */
  const views = regions.map(id => ({ slug: id, region: id, title: world.regions[id].title }));
  for (const [slug, city] of Object.entries(world.cities)) {
    if (!regions.includes(city.region)) continue;
    const duplicate = views.find(view => view.slug === slug);
    if (duplicate && duplicate.region !== city.region) throw new Error(`City/region route collision: ${slug}`);
    if (duplicate) views.splice(views.indexOf(duplicate), 1);
    views.push({ slug, region: city.region, title: city.title, city });
  }
  const metadata = directory && existsSync(join(directory, 'publication.json')) ? read(join(directory, 'publication.json')) : undefined;
  const id = process.env.PUBLICATION_RELEASE_ID ?? (metadata?.format === 'r2-region-v1' ? metadata.id : undefined);
  if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new Error('Invalid publication release id');
  const releaseBase = directory && id ? `/releases/${id}` : '';
  return { directory, releaseBase, world, views, home: views.find(v => v.slug === world.defaultCity) ?? views[0] };
}

export async function loadRegionMetadata(publication, region) {
  if (process.env.SHARED_WORKER_BUILD === '1') return {};
  const local = join(publication.directory ?? join(root, 'data/web'), 'regions', region, 'data/world.json');
  if (existsSync(local)) return read(local);
  if (publication.directory || !process.env.TILES_ORIGIN) return {};
  try {
    const response = await fetch(`${process.env.TILES_ORIGIN.replace(/\/+$/, '')}/regions/${region}/data/world.json`);
    return response.ok ? await response.json() : {};
  } catch { return {}; }
}

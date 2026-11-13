import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { parseRegionAlias, parseRegionPointer, publicReleaseKey, type RegionPointer } from '../../shared/src/release-protocol.ts';

export interface R2Transport {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, body: Uint8Array, metadata: { contentType: string; cacheControl: string }): Promise<number>;
}
type Runner = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; log: (message: string) => void }) => Promise<string>;
const immutable = 'public, max-age=31536000, immutable';
const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.avif': 'image/avif', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
export function publicSiteOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('SITE_ORIGIN must be an HTTPS origin without credentials, path, query or fragment');
  return url.origin;
}

/** Cloudflare REST, paced across reads and writes; test transports never contact the network. */
export async function createR2Transport(root: string, run: Runner, log: (message: string) => void, dependencies: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}) {
  let fileEnv: Record<string, string | undefined> = {};
  try { fileEnv = parseEnv(await readFile(join(root, '.env'), 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const env = { ...fileEnv, ...process.env };
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!account || !/^[a-zA-Z0-9]+$/.test(account)) throw new Error('CLOUDFLARE_ACCOUNT_ID is required for R2 publication');
  const request = dependencies.fetch ?? fetch, sleep = dependencies.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let token = env.CLOUDFLARE_API_TOKEN ?? '', nextSlot = 0;
  const refresh = async () => {
    // Capture token output privately; never forward OAuth credentials to the publication log.
    token = (await run('npx', ['-y', 'wrangler@4', 'auth', 'token'], { cwd: root, env, log: () => {} })).trim().split('\n').at(-1) ?? '';
    if (!token) throw new Error('Wrangler did not return an authentication token; run npx wrangler login');
  };
  const api = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  async function call(path: string, init: RequestInit = {}, missing = false): Promise<Response> {
    if (!token) await refresh();
    for (let attempt = 1; ; attempt++) {
      const slot = Math.max(Date.now(), nextSlot); nextSlot = slot + 1000 / 3.8;
      await sleep(Math.max(0, slot - Date.now()));
      try {
        const response = await request(api + path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
        if (missing && response.status === 404) return response;
        if (response.ok) return response;
        if ([401, 403].includes(response.status) && !env.CLOUDFLARE_API_TOKEN) await refresh();
        if (response.status === 429) nextSlot = Date.now() + 30000;
        if (![401, 403, 408, 429].includes(response.status) && response.status < 500) throw new Error(`Cloudflare request failed (${response.status})`);
        if (attempt >= 8) throw new Error(`Cloudflare request failed (${response.status})`);
      } catch (error) {
        if (attempt >= 8 || error instanceof Error && /^Cloudflare request failed \(4/.test(error.message) && !/\((401|403|408|429)\)/.test(error.message)) throw error;
      }
      await sleep(attempt * 2000);
    }
  }
  const objectPath = (key: string) => `/r2/buckets/isometricworldtiles/objects/${key.split('/').map(encodeURIComponent).join('/')}`;
  const transport: R2Transport = {
    async get(key) { const response = await call(objectPath(key), {}, true); return response.status === 404 ? null : new Uint8Array(await response.arrayBuffer()); },
    async put(key, body, metadata) {
      const response = await call(objectPath(key), { method: 'PUT', body: body as BodyInit, headers: { 'Content-Type': metadata.contentType, 'Cache-Control': metadata.cacheControl } });
      const result = await response.json() as { success?: boolean; result?: { size?: number | string } };
      if (!result.success || Number(result.result?.size) !== body.byteLength) throw new Error(`R2 stored size mismatch: ${key}`);
      return Number(result.result?.size);
    },
  };
  let origin: string;
  if (env.SITE_DOMAIN) origin = publicSiteOrigin(`https://${env.SITE_DOMAIN}`);
  else if (env.SITE_ORIGIN) origin = publicSiteOrigin(env.SITE_ORIGIN);
  else {
    const response = await call('/workers/subdomain');
    const result = await response.json() as { success?: boolean; result?: { subdomain?: string } };
    const subdomain = result.result?.subdomain;
    if (!result.success || !subdomain || !/^[a-z0-9-]+$/.test(subdomain)) throw new Error('Cannot resolve Workers public origin; set SITE_ORIGIN or SITE_DOMAIN');
    origin = publicSiteOrigin(`https://isometricworld.${subdomain}.workers.dev`);
  }
  log('R2 target: isometricworldtiles (private binding)');
  return { transport, origin };
}

export async function publishRegionRelease(transport: R2Transport, pointer: RegionPointer, directory: string, files: string[], log: (message: string) => void = () => {}) {
  if (!parseRegionPointer(pointer, pointer.region)) throw new Error('Invalid region activation pointer');
  const keys = files.map(relative => {
    const key = publicReleaseKey(`/releases/${pointer.id}/${relative}`);
    if (!key || relative.startsWith('regions/') && !relative.startsWith(`regions/${pointer.region}/`)) throw new Error(`Invalid release asset: ${relative}`);
    return key;
  });
  async function metadata(key: string) {
    const bytes = await transport.get(key);
    if (!bytes) return null;
    try { return JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown; } catch { throw new Error(`Invalid remote publication metadata: ${key}`); }
  }
  // Check every claim before the first write, including aliases left by removed cities.
  for (const route of pointer.routes) {
    const region = await metadata(`regions/${route}/current.json`), alias = await metadata(`routes/${route}.json`);
    if (region !== null && (!parseRegionPointer(region, route) || route !== pointer.region)) throw new Error(`Route ${route} belongs to another region or invalid publication`);
    if (alias !== null && parseRegionAlias(alias)?.region !== pointer.region) throw new Error(`Route ${route} belongs to another region or non-region route owner`);
  }
  const home = await metadata('home.json');
  if (home !== null && !parseRegionAlias(home)) throw new Error('Invalid remote home owner; refusing to replace it');
  for (let index = 0; index < files.length; index++) {
    const body = await readFile(join(directory, files[index])), key = keys[index];
    const storedSize = await transport.put(key, body, { contentType: types[extname(files[index])] ?? 'application/octet-stream', cacheControl: immutable });
    if (storedSize !== body.byteLength) throw new Error(`R2 stored size mismatch: ${key}`);
    if ((index + 1) % 200 === 0) log(`Uploaded and verified ${index + 1}/${files.length}`);
  }
  async function putJson(key: string, value: unknown) {
    const body = Buffer.from(JSON.stringify(value));
    if (await transport.put(key, body, { contentType: 'application/json', cacheControl: 'no-cache' }) !== body.byteLength) throw new Error(`R2 stored size mismatch: ${key}`);
    const stored = await transport.get(key);
    if (!stored || !Buffer.from(stored).equals(body)) throw new Error(`R2 metadata verification failed: ${key}`);
  }
  for (const route of pointer.routes) if (route !== pointer.region) await putJson(`routes/${route}.json`, { version: 1, region: pointer.region });
  if (home === null) await putJson('home.json', { version: 1, region: pointer.region });
  // This is the only activation write. Previous region pointers survive every earlier failure.
  const activation = `regions/${pointer.region}/current.json`;
  try { await putJson(activation, pointer); }
  catch {
    // A lost PUT response may follow a committed pointer; reconcile without rolling back.
    try {
      const stored = await metadata(activation);
      if (JSON.stringify(stored) === JSON.stringify(pointer)) return;
    } catch { /* Preserve the candidate and report the ambiguous activation below. */ }
    throw new Error(`Region activation uncertain for ${pointer.region}, candidate ${pointer.id}; retry this candidate to reconcile`);
  }
}

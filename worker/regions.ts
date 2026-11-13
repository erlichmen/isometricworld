import { isRegionSlug, parseRegionAlias, parseRegionPointer, publicReleaseKey } from '../shared/src/release-protocol.ts';

export interface R2Object {
  body: ReadableStream<Uint8Array>;
  size: number;
  httpEtag: string;
  uploaded: Date;
  text(): Promise<string>;
  writeHttpMetadata(headers: Headers): void;
}
export interface RegionBucket { get(key: string): Promise<R2Object | null> }

async function json(bucket: RegionBucket, key: string): Promise<unknown> {
  const object = await bucket.get(key);
  if (!object) return;
  try { return JSON.parse(await object.text()); } catch { return; }
}
const missing = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

async function respond(request: Request, object: R2Object, immutable: boolean): Promise<Response> {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set('Last-Modified', object.uploaded.toUTCString());
  headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  const condition = request.headers.get('If-None-Match');
  if (condition?.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === object.httpEtag)) return new Response(null, { status: 304, headers });
  headers.set('Content-Length', String(object.size));
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}

/** Undefined means a shared application asset; dynamic routes never fall back to stale bundled pages. */
export async function regionResponse(request: Request, bucket: RegionBucket): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  if (path.startsWith('/releases/')) {
    const key = publicReleaseKey(path);
    if (!key) return missing();
    const object = await bucket.get(key);
    return object ? respond(request, object, true) : missing();
  }
  let slug = path.replace(/^\/|\/$/g, '').toLowerCase();
  let owner: string;
  if (path === '/') {
    const home = parseRegionAlias(await json(bucket, 'home.json'));
    if (!home) return missing();
    owner = home.region;
  } else {
    if (!isRegionSlug(slug)) {
      // Only these shared application assets may use the bundled viewer deployment.
      if (/^\/(?:_astro\/[a-zA-Z0-9_.-]+|favicon\.(?:svg|ico)|apple-touch-icon\.png|icon-(?:192|512)\.png|icon-maskable-512\.png|site\.webmanifest|og\/[a-z0-9-]+\.jpg)$/.test(path)) return;
      return missing();
    }
    owner = slug;
  }
  let pointer = parseRegionPointer(await json(bucket, `regions/${owner}/current.json`), owner);
  if (path !== '/' && !pointer) {
    const alias = parseRegionAlias(await json(bucket, `routes/${slug}.json`));
    if (!alias) return missing();
    owner = alias.region;
    pointer = parseRegionPointer(await json(bucket, `regions/${owner}/current.json`), owner);
  }
  if (!pointer) return missing();
  if (path === '/') slug = pointer.home;
  if (!pointer.routes.includes(slug)) return missing();
  if (path !== '/' && path !== `/${slug}`) {
    const url = new URL(request.url); url.pathname = `/${slug}`;
    return new Response(null, { status: 301, headers: { Location: url.href, 'Cache-Control': 'no-cache' } });
  }
  const prefix = `releases/${pointer.id}/site/${slug}`;
  const object = await bucket.get(`${prefix}/index.html`) ?? await bucket.get(`${prefix}.html`);
  return object ? respond(request, object, false) : missing();
}

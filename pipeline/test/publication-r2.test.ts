import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../../worker/index.ts';
import type { RegionBucket } from '../../worker/regions.ts';
import type { RegionPointer } from '../../shared/src/release-protocol.ts';
import { createR2Transport, publicSiteOrigin, publishRegionRelease, type R2Transport } from '../src/publication-r2.ts';
const first = '00000000-0000-4000-8000-000000000001', second = '00000000-0000-4000-8000-000000000002', third = '00000000-0000-4000-8000-000000000003';
function fixture() {
  const objects = new Map<string, Uint8Array>(), writes: string[] = [], metadata = new Map<string, { contentType: string; cacheControl: string }>();
  let fail = '';
  const transport: R2Transport = {
    async get(key) { return objects.get(key) ?? null; },
    async put(key, body, headers) { writes.push(key); if (key === fail) throw new Error('Mock upload failure'); objects.set(key, body); metadata.set(key, headers); },
  };
  const bucket: RegionBucket = { async get(key) {
    const bytes = objects.get(key); if (!bytes) return null;
    return { body: new Response(bytes).body!, size: bytes.byteLength, httpEtag: '"fixture"', uploaded: new Date(), text: async () => Buffer.from(bytes).toString(), writeHttpMetadata: headers => { headers.set('Content-Type', metadata.get(key)?.contentType ?? 'application/octet-stream'); } };
  } };
  const env = { TILES: bucket, ASSETS: { fetch: async () => new Response('shared worker') } };
  return { objects, writes, transport, metadata, fail: (key: string) => { fail = key; }, request: (path: string) => worker.fetch(new Request(`https://map.example${path}`), env) };
}
async function candidate(t: { after(fn: () => unknown): void }, region: string, id: string, city?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'publication-r2-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const pointer: RegionPointer = { version: 1, region, id, routes: [region, ...(city ? [city] : [])], home: city ?? region };
  const files = [`site/${region}/index.html`, ...(city ? [`site/${city}/index.html`] : []), `site/_astro/app.js`, `regions/${region}/data/world.json`, `regions/${region}/tiles/map/8/-2/1.png`];
  for (const file of files) { await mkdir(join(directory, file, '..'), { recursive: true }); await writeFile(join(directory, file), file.endsWith('html') ? `${region}:${file}` : '{}'); }
  return { directory, pointer, files };
}

test('real uploader makes Beta available in the unchanged Worker and leaves Alpha and home intact', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Network forbidden'); });
  const f = fixture(), alpha = await candidate(t, 'alpha', first, 'alpha-city'), beta = await candidate(t, 'beta', second);
  await publishRegionRelease(f.transport, alpha.pointer, alpha.directory, alpha.files);
  assert.match(await (await f.request('/alpha-city')).text(), /alpha:/);
  const home = f.objects.get('home.json'), pointer = f.objects.get('regions/alpha/current.json');
  assert.equal((await f.request('/beta')).status, 404);
  f.writes.length = 0;
  await publishRegionRelease(f.transport, beta.pointer, beta.directory, beta.files);
  assert.match(await (await f.request('/beta')).text(), /beta:/);
  assert.match(await (await f.request('/alpha')).text(), /alpha:/);
  assert.match(await (await f.request('/')).text(), /alpha:/);
  assert.deepEqual(f.objects.get('home.json'), home); assert.deepEqual(f.objects.get('regions/alpha/current.json'), pointer);
  assert.ok(f.writes.every(key => key.startsWith(`releases/${second}/`) || key === 'regions/beta/current.json'));
  assert.equal(f.writes.at(-1), 'regions/beta/current.json');
  const asset = await f.request(`/releases/${second}/site/_astro/app.js`);
  assert.equal(asset.headers.get('content-type'), 'text/javascript'); assert.match(asset.headers.get('cache-control')!, /immutable/);
  const png = await f.request(`/releases/${second}/regions/beta/tiles/map/8/-2/1.png`);
  assert.equal(png.status, 200); assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal((await f.request(`/releases/${second}/publication.json`)).status, 404);
});

test('upload and activation failures preserve old release; same candidate retries', async t => {
  const f = fixture(), alpha = await candidate(t, 'alpha', first), next = await candidate(t, 'alpha', second, 'city');
  await publishRegionRelease(f.transport, alpha.pointer, alpha.directory, alpha.files);
  const before = f.objects.get('regions/alpha/current.json');
  f.fail(`releases/${second}/${next.files[0]}`);
  await assert.rejects(publishRegionRelease(f.transport, next.pointer, next.directory, next.files), /Mock upload/);
  assert.deepEqual(f.objects.get('regions/alpha/current.json'), before);
  f.fail('regions/alpha/current.json');
  await assert.rejects(publishRegionRelease(f.transport, next.pointer, next.directory, next.files), /activation uncertain/);
  assert.deepEqual(f.objects.get('regions/alpha/current.json'), before);
  assert.equal((await f.request('/city')).status, 404);
  f.fail(''); await publishRegionRelease(f.transport, next.pointer, next.directory, next.files);
  assert.match(await (await f.request('/city')).text(), /alpha:/);
  const removed = await candidate(t, 'alpha', third);
  await publishRegionRelease(f.transport, removed.pointer, removed.directory, removed.files);
  assert.equal((await f.request('/city')).status, 404);
  assert.ok(f.objects.has('routes/city.json'));
});

test('rejects route ownership conflicts, malformed home and unsafe assets before any mutation', async t => {
  const f = fixture(), alpha = await candidate(t, 'alpha', first, 'city'), beta = await candidate(t, 'beta', second, 'city');
  await publishRegionRelease(f.transport, alpha.pointer, alpha.directory, alpha.files); f.writes.length = 0;
  await assert.rejects(publishRegionRelease(f.transport, beta.pointer, beta.directory, beta.files), /Route city belongs/);
  assert.deepEqual(f.writes, []);
  const regionCollision = { ...beta.pointer, routes: ['beta', 'alpha'], home: 'beta' };
  await assert.rejects(publishRegionRelease(f.transport, regionCollision, beta.directory, beta.files), /Route alpha belongs/);
  f.objects.set('routes/beta.json', Buffer.from(JSON.stringify({ version: 1, owner: 'other-service' })));
  await assert.rejects(publishRegionRelease(f.transport, beta.pointer, beta.directory, beta.files), /non-region route owner/);
  f.objects.delete('routes/beta.json');
  for (const file of ['../secret', 'world.json', 'site/_headers', 'site/_redirects', 'regions/alpha/data/world.json']) await assert.rejects(publishRegionRelease(f.transport, beta.pointer, beta.directory, [file]), /Invalid release asset/);
  const solo = await candidate(t, 'beta', second);
  f.objects.set('home.json', Buffer.from('{}'));
  await assert.rejects(publishRegionRelease(f.transport, solo.pointer, solo.directory, solo.files), /Invalid remote home/);
  assert.deepEqual(f.writes, []);
});

test('REST transport uses root env, privately refreshes OAuth, retries auth/rate failures and accepts successful PUTs without size checks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publication-rest-')); t.after(() => rm(root, { recursive: true, force: true }));
  const envNames = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'SITE_DOMAIN', 'SITE_ORIGIN'];
  const old = Object.fromEntries(envNames.map(key => [key, process.env[key]]));
  for (const name of envNames) delete process.env[name];
  t.after(() => { for (const [key, value] of Object.entries(old)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  await writeFile(join(root, '.env'), 'CLOUDFLARE_ACCOUNT_ID=abc123\nSITE_ORIGIN=https://map.example\n');
  const logs: string[] = [], calls: string[] = [], waits: number[] = [];
  let refreshes = 0, attempts = 0;
  const { transport, origin } = await createR2Transport(root, async (command, args, options) => { assert.equal(command, 'npx'); assert.deepEqual(args, ['-y', 'wrangler@4', 'auth', 'token']); options.log('SECRET_TOKEN'); refreshes++; return 'SECRET_TOKEN'; }, line => logs.push(line), {
    sleep: async ms => { waits.push(ms); },
    fetch: async (input, init) => {
      calls.push(String(input)); assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer SECRET_TOKEN');
      if (++attempts === 1) return new Response(null, { status: 401 });
      if (attempts === 2) return new Response(null, { status: 429 });
      if (init?.method === 'PUT' && String(input).endsWith('/failed')) return Response.json({ success: false });
      if (init?.method === 'PUT') { assert.equal(new Headers(init.headers).get('Content-Type'), 'text/plain'); assert.equal(new Headers(init.headers).get('Cache-Control'), 'no-cache'); return Response.json({ success: true, result: { size: 3 } }); }
      return new Response(null, { status: 404 });
    },
  });
  assert.equal(origin, 'https://map.example');
  await transport.put('key', Buffer.from('abc'), { contentType: 'text/plain', cacheControl: 'no-cache' });
  assert.equal(await transport.get('missing'), null);
  assert.equal(refreshes, 2); assert.ok(waits.some(ms => ms >= 29000));
  assert.ok(calls.every(url => url.startsWith('https://api.cloudflare.com/client/v4/accounts/abc123/r2/buckets/isometricworldtiles/objects/')));
  assert.ok(logs.every(line => !line.includes('SECRET_TOKEN')));
  await transport.put('different-size', Buffer.from('longer'), { contentType: 'text/plain', cacheControl: 'no-cache' });
  await assert.rejects(transport.put('failed', Buffer.from('abc'), { contentType: 'text/plain', cacheControl: 'no-cache' }), /R2 upload failed/);
});

test('resolves public Workers origin with readonly API and validates explicit origin', async t => {
  for (const origin of ['http://map.example', 'https://user:secret@map.example', 'https://map.example/path', 'https://map.example?x=1', 'https://map.example#x']) assert.throws(() => publicSiteOrigin(origin));
  assert.equal(publicSiteOrigin('https://map.example/'), 'https://map.example');
  const root = await mkdtemp(join(tmpdir(), 'publication-origin-')); t.after(() => rm(root, { recursive: true, force: true }));
  const names = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'SITE_DOMAIN', 'SITE_ORIGIN'];
  const old = Object.fromEntries(names.map(key => [key, process.env[key]]));
  for (const name of names) delete process.env[name];
  t.after(() => { for (const [key, value] of Object.entries(old)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  await writeFile(join(root, '.env'), 'CLOUDFLARE_ACCOUNT_ID=abc123\nCLOUDFLARE_API_TOKEN=fixture\n');
  const urls: string[] = [];
  const connection = await createR2Transport(root, async () => { throw Error('OAuth forbidden'); }, () => {}, { sleep: async () => {}, fetch: async input => { urls.push(String(input)); return Response.json({ success: true, result: { subdomain: 'account-name' } }); } });
  assert.equal(connection.origin, 'https://isometricworld.account-name.workers.dev');
  assert.deepEqual(urls, ['https://api.cloudflare.com/client/v4/accounts/abc123/workers/subdomain']);
});


test('reconciles pointer committed before a lost response, and reports unreadable activation as uncertain', async t => {
  const f = fixture(), alpha = await candidate(t, 'alpha', first), next = await candidate(t, 'alpha', second);
  await publishRegionRelease(f.transport, alpha.pointer, alpha.directory, alpha.files);
  const basePut = f.transport.put.bind(f.transport), baseGet = f.transport.get.bind(f.transport);
  let unreadable = false;
  f.transport.put = async (key, bytes, headers) => {
    const size = await basePut(key, bytes, headers);
    if (key === 'regions/alpha/current.json') { if (unreadable) f.transport.get = async key => { if (key === 'regions/alpha/current.json') throw Error('Read failed'); return baseGet(key); }; throw Error('Response lost'); }
    return size;
  };
  await publishRegionRelease(f.transport, next.pointer, next.directory, next.files);
  assert.match(await (await f.request('/alpha')).text(), /alpha:/);
  unreadable = true;
  await assert.rejects(publishRegionRelease(f.transport, alpha.pointer, alpha.directory, alpha.files), new RegExp(`activation uncertain.*${first}`));
  assert.equal(JSON.parse(Buffer.from(f.objects.get('regions/alpha/current.json')!).toString()).id, first, 'uncertain does not imply previous pointer survived');
});


test('successful publication does not read uploaded files or metadata back', async t => {
  const f = fixture(), release = await candidate(t, 'alpha', first, 'city');
  const get = f.transport.get.bind(f.transport);
  f.transport.get = async key => {
    assert.ok(!f.writes.includes(key), `Unexpected upload readback: ${key}`);
    return get(key);
  };
  await publishRegionRelease(f.transport, release.pointer, release.directory, release.files);
  assert.equal(f.writes.at(-1), 'regions/alpha/current.json');
});

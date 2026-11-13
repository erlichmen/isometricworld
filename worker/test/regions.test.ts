import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../index.ts';
import type { RegionBucket } from '../regions.ts';
import { isPublicRouteSlug, parseRegionAlias, parseRegionPointer, publicReleaseKey } from '../../shared/src/release-protocol.ts';
import { deployWorker } from '../../pipeline/src/deploy.ts';
import { BuildManager } from '../../editor/server/builds.ts';

const alpha = '00000000-0000-4000-8000-000000000001', beta = '00000000-0000-4000-8000-000000000002';
function fixture() {
  const objects = new Map<string, string>(), reads: string[] = [];
  const bucket: RegionBucket = { async get(key) {
    reads.push(key);
    const text = objects.get(key);
    if (text === undefined) return null;
    return { body: new Response(text).body!, size: new TextEncoder().encode(text).length, httpEtag: '"test-etag"', uploaded: new Date('2026-01-01T00:00:00Z'), text: async () => text,
      writeHttpMetadata: headers => { headers.set('Content-Type', key.endsWith('.html') ? 'text/html' : 'application/octet-stream'); headers.set('Cache-Control', 'wrong stored policy'); } };
  } };
  const env = { TILES: bucket, ASSETS: { fetch: async () => new Response('shared') } };
  const put = (key: string, value: unknown) => objects.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  const activate = (region: string, id: string, routes = [region], home = region) => put(`regions/${region}/current.json`, { version: 1, region, id, routes, home });
  const request = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://map.example${path}`, init), env);
  return { objects, reads, put, activate, request };
}

test('routes independent regions and a newly published region without changing the Worker', async () => {
  const f = fixture();
  f.activate('alpha', alpha); f.put(`releases/${alpha}/site/alpha/index.html`, 'Alpha');
  assert.equal(await (await f.request('/alpha')).text(), 'Alpha');
  assert.equal((await f.request('/beta')).status, 404);
  f.activate('beta', beta); f.put(`releases/${beta}/site/beta.html`, 'Beta');
  assert.equal(await (await f.request('/beta')).text(), 'Beta');
  assert.equal(await (await f.request('/alpha')).text(), 'Alpha');
});

test('checks alias ownership, removed cities, home selection and missing HTML', async () => {
  const f = fixture();
  f.activate('alpha', alpha, ['alpha', 'alpha-city'], 'alpha-city');
  f.put('routes/alpha-city.json', { version: 1, region: 'alpha' });
  f.put('home.json', { version: 1, region: 'alpha' });
  f.put(`releases/${alpha}/site/alpha-city/index.html`, 'City');
  assert.equal(await (await f.request('/alpha-city')).text(), 'City');
  const canonical = await f.request('/Alpha-City/?at=1,2,3');
  assert.equal(canonical.status, 301);
  assert.equal(canonical.headers.get('location'), 'https://map.example/alpha-city?at=1,2,3');
  assert.equal(await (await f.request('/')).text(), 'City');
  assert.equal((await f.request('/alpha')).status, 404);
  f.activate('alpha', alpha);
  assert.equal((await f.request('/alpha-city')).status, 404);
  f.activate('beta', beta, ['beta', 'alpha-city']);
  f.put(`releases/${beta}/site/alpha-city/index.html`, 'Wrong owner');
  assert.equal((await f.request('/alpha-city')).status, 404);
});

test('rejects malformed/unsafe pointers, aliases and unregistered routes', async () => {
  const f = fixture();
  for (const value of ['not json', { version: 2, region: 'alpha', id: alpha, routes: ['alpha'], home: 'alpha' },
    { version: 1, region: 'beta', id: alpha, routes: ['beta'], home: 'beta' },
    { version: 1, region: 'alpha', id: '../secret', routes: ['alpha'], home: 'alpha' },
    { version: 1, region: 'alpha', id: alpha, routes: ['alpha'], home: 'missing' }]) {
    f.put('regions/alpha/current.json', value);
    assert.equal((await f.request('/alpha')).status, 404);
  }
  f.put('routes/city.json', { version: 1, region: '../alpha' });
  assert.equal((await f.request('/city')).status, 404);
  assert.equal((await f.request('/unknown')).status, 404);
  assert.equal((await f.request('/')).status, 404);
  assert.ok(f.reads.every(key => !key.includes('..')));
});

test('serves metadata, HEAD and conditional responses with mutable page caching', async () => {
  const f = fixture(); f.activate('alpha', alpha); f.put(`releases/${alpha}/site/alpha/index.html`, 'Alpha');
  const page = await f.request('/alpha');
  assert.equal(page.headers.get('content-type'), 'text/html');
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.equal(page.headers.get('content-length'), '5');
  assert.equal(page.headers.get('etag'), '"test-etag"');
  assert.equal(page.headers.get('last-modified'), 'Thu, 01 Jan 2026 00:00:00 GMT');
  const head = await f.request('/alpha', { method: 'HEAD' });
  assert.equal(await head.text(), ''); assert.equal(head.headers.get('content-length'), '5');
  const cached = await f.request('/alpha', { headers: { 'If-None-Match': '"other", W/"test-etag"' } });
  assert.equal(cached.status, 304); assert.equal(await cached.text(), '');
  assert.equal((await f.request('/alpha', { method: 'POST' })).status, 405);
});

test('serves only public immutable release assets and shared viewer assets', async () => {
  const f = fixture();
  const asset = `/releases/${alpha}/regions/alpha/tiles/map/8/-2/1.avif`;
  f.put(asset.slice(1), 'tile');
  const response = await f.request(asset);
  assert.equal(await response.text(), 'tile'); assert.match(response.headers.get('cache-control')!, /immutable/);
  assert.equal(await (await f.request(asset, { method: 'HEAD' })).text(), '');
  assert.equal((await f.request(asset, { headers: { 'If-None-Match': '*' } })).status, 304);
  for (const path of [`/releases/${alpha}/publication.json`, `/releases/${alpha}/world.json`, `/releases/${alpha}/sources/a.png`, `/releases/${alpha}/site/_headers`, `/releases/${alpha}/site/secret.json`, `/releases/${alpha}/regions/alpha/current.json`, '/regions/alpha/current.json', '/home.json', '/routes/alpha.json', `/releases/${alpha}/site/%2e%2e%2fsecret`]) {
    f.put(path.slice(1), 'private'); assert.equal((await f.request(path)).status, 404, path);
  }
  f.put(`releases/${alpha}/regions/alpha/tiles/map/8/-2/1.png`, 'png tile');
  assert.equal(await (await f.request(`/releases/${alpha}/regions/alpha/tiles/map/8/-2/1.png`)).text(), 'png tile');
  assert.equal(await (await f.request('/favicon.svg')).text(), 'shared');
  assert.equal((await f.request('/unknown/path')).status, 404);
});

test('shared protocol validates exact metadata and all built public path forms', () => {
  assert.ok(parseRegionPointer({ version: 1, region: 'alpha', id: alpha, routes: ['alpha', 'city'], home: 'city' }));
  assert.equal(parseRegionPointer({ version: 1, region: 'alpha', id: alpha, routes: ['alpha', 'alpha'], home: 'alpha' }), undefined);
  assert.equal(parseRegionAlias({ version: 1, region: 'alpha', extra: true }), undefined);
  for (const region of ['p', 'releases']) {
    assert.equal(isPublicRouteSlug(region), false);
    assert.equal(parseRegionAlias({ version: 1, region }), undefined);
    assert.equal(parseRegionPointer({ version: 1, region, id: alpha, routes: [region], home: region }), undefined);
    assert.equal(parseRegionPointer({ version: 1, region: 'alpha', id: alpha, routes: ['alpha', region], home: 'alpha' }), undefined);
  }
  for (const name of ['site/_astro/MapPage.astro_astro_type_script_index_0_lang.123abc.js', 'site/alpha/index.html', 'site/alpha.html', 'site/og/alpha.jpg', 'site/site.webmanifest', 'regions/alpha/data/world.json', 'regions/alpha/data/roads.a123.json', 'regions/alpha/data/tiles-map.123abc.json', 'regions/alpha/preview/alpha-port.12ab.avif', 'regions/alpha/preview/alpha-port.12ab.png', 'regions/alpha/tiles/map/8/-2/1.png']) assert.ok(publicReleaseKey(`/releases/${alpha}/${name}`), name);
  for (const name of ['site//alpha.html', 'site/../alpha.html', 'site/alpha%2f.html', 'site/_headers', 'regions/alpha/data/source.json', 'regions/alpha/tiles/photo/8/1/2.avif', 'regions/alpha/tiles/photo/8/1/2.png']) assert.equal(publicReleaseKey(`/releases/${alpha}/${name}`), undefined, name);
});

test('preserves analytics endpoints before R2 routing', async t => {
  const f = fixture();
  const upstream: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => { upstream.push(String(input)); return new Response('analytics script'); });
  const script = await f.request('/p/s.js');
  assert.equal(await script.text(), 'analytics script');
  assert.equal(script.headers.get('cache-control'), 'public, max-age=3600');
  assert.deepEqual(upstream, ['https://api.pirsch.io/pa.js']);
  assert.equal((await f.request('/p/v?url=https://map.example/alpha')).status, 202);
  assert.equal((await f.request('/p/v?url=https://other.example/alpha')).status, 400);
  assert.equal((await f.request('/p/e', { method: 'POST', body: JSON.stringify({ url: 'https://map.example/alpha' }) })).status, 202);
  assert.equal((await f.request('/p/k', { method: 'POST' })).status, 202);
  assert.equal((await f.request('/p/unknown')).status, 404);
  assert.deepEqual(f.reads, []);
});

test('shared Worker deployment requires confirmation and a successful build', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-deploy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const builds = new BuildManager(root);
  const calls: unknown[] = [];
  const run = (command: string, args: string[], env?: NodeJS.ProcessEnv) => {
    assert.ok(existsSync(builds.lockPath), 'build and Wrangler retain the shared lock');
    if (command === 'npm') { assert.equal(env?.SHARED_WORKER_BUILD, '1'); assert.equal(env?.STATIC_PUBLICATION_DIR, undefined); }
    calls.push([command, args]); return 0;
  };
  assert.equal(await deployWorker({ yes: false, confirm: async () => false, run }, root), 0);
  assert.equal(calls.length, 0);
  assert.equal(existsSync(builds.lockPath), false);
  assert.equal(await deployWorker({ yes: true, confirm: async () => { throw Error('unexpected prompt'); }, run, domain: 'map.example' }, root), 0);
  assert.deepEqual(calls, [['npm', ['run', 'build']], ['npx', ['wrangler', 'deploy', '--domain', 'map.example']]]);
  await builds.withSaveLock(async () => {});
  calls.length = 0;
  assert.equal(await deployWorker({ yes: false, confirm: async () => {
    assert.equal(existsSync(builds.lockPath), false, 'confirmation precedes lock acquisition'); return true;
  }, run: (command, args) => { calls.push([command, args]); return 1; } }, root), 1);
  assert.deepEqual(calls, [['npm', ['run', 'build']]]);
  await builds.withSaveLock(async () => {});
});

test('an existing publication lock blocks deployment commands but not cancellation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-deploy-busy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const builds = new BuildManager(root), lock = await builds.acquirePublicationLock();
  let calls = 0;
  const run = () => { calls++; return 0; };
  assert.equal(await deployWorker({ yes: false, confirm: async () => false, run }, root), 0);
  await assert.rejects(deployWorker({ yes: true, confirm: async () => true, run }, root), /active/);
  assert.equal(calls, 0);
  assert.equal(JSON.parse(await readFile(builds.lockPath, 'utf8')).token, lock.token);
  await builds.release(lock.token);
});

test('build and Wrangler failures release the deployment lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-deploy-failure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const builds = new BuildManager(root);
  for (const failedCommand of ['npm', 'npx']) for (const throws of [false, true]) {
    const calls: string[] = [];
    const result = deployWorker({ yes: true, confirm: async () => true, run: command => {
      assert.ok(existsSync(builds.lockPath));
      calls.push(command);
      if (command !== failedCommand) return 0;
      if (throws) throw new Error('command failed');
      return 2;
    } }, root);
    if (throws) await assert.rejects(result, /command failed/);
    else assert.equal(await result, 2);
    assert.deepEqual(calls, failedCommand === 'npm' ? ['npm'] : ['npm', 'npx']);
    await builds.withSaveLock(async () => {});
  }
});

test('deployment npm script forwards --yes to its command', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-deploy-argv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const actual = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  // Exercise npm's real argument parsing with a harmless argv probe instead of the deployment program.
  const deploy = actual.scripts.deploy.replace('tsx src/deploy.ts', 'node src/argv.mjs');
  assert.notEqual(deploy, actual.scripts.deploy);
  await mkdir(join(root, 'pipeline/src'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, workspaces: ['pipeline'], scripts: { deploy } }));
  await writeFile(join(root, 'pipeline/package.json'), JSON.stringify({ name: 'pipeline', private: true }));
  await writeFile(join(root, 'pipeline/src/argv.mjs'), 'console.log("FORWARDED:" + JSON.stringify(process.argv.slice(2)))');
  const result = spawnSync('npm', ['run', 'deploy', '--', '--yes'], { cwd: root, encoding: 'utf8', env: { ...process.env, npm_config_offline: 'true' } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /FORWARDED:\["--yes"\]/);
});

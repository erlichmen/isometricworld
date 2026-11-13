import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { BuildManager, atomicJson, readBuildWorld } from '../server/builds.ts';
import { PublicationManager, type PublicationJob } from '../server/publications.ts';
import { startPublicationPreview } from '../server/publication-preview.ts';
import { createApi } from '../server/api.ts';
import { Readable } from 'node:stream';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
const id = '12345678-1234-4234-8234-123456789abc';
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'publication-editor-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'shared/src'), { recursive: true });
  const world = { regions: { sample: { title: 'Sample', origin: { lat: 32, lon: 34, h: 0 }, headingDeg: 30, country: 'Test', municipalities: [], credits: ['© OpenStreetMap contributors', 'Copernicus DEM © DLR, Airbus', 'Painted with AI'] } }, areas: {}, cities: { sample: { title: 'Sample', region: 'sample', center: [32, 34], widthM: 1000 } }, defaultCity: 'sample' };
  await writeFile(join(root, 'shared/src/world.json'), JSON.stringify(world)); return root;
}
test('publication worker survives manager reload, streams logs and shares save/build lock', async t => {
  const root = await fixture(t), worker = join(root, 'worker.mjs');
  await writeFile(worker, `import {readFile,writeFile,unlink,rmdir} from 'node:fs/promises'; import {join} from 'node:path'; const [root,id]=process.argv.slice(2),d=join(root,'data/editor/publications',id),l=join(root,'data/editor/build.lock'); for(let i=0;i<100;i++){try{await readFile(join(d,'ready'));break}catch{await new Promise(r=>setTimeout(r,10))}} console.log('mock prepare progress'); await new Promise(r=>setTimeout(r,300));const j=JSON.parse(await readFile(join(d,'job.json')));j.status='succeeded';j.finishedAt=new Date().toISOString(); await writeFile(join(d,'job.json'),JSON.stringify(j));const lock=JSON.parse(await readFile(join(l,'owner.json')));await unlink(join(l,lock.token));await unlink(join(l,'owner.json'));await rmdir(l);`);
  const builds = new BuildManager(root), manager = new PublicationManager(builds, worker), revision = (await readBuildWorld(root)).revision;
  await assert.rejects(manager.start('prepare', '../sample', revision), /Invalid region/);
  await assert.rejects(manager.start('prepare', 'sample', '0'.repeat(64)), /changed/);
  const job = await manager.start('prepare', 'sample', revision);
  await assert.rejects(builds.withSaveLock(async () => {}), /active/);
  await assert.rejects(manager.start('prepare', 'sample', revision), /active/);
  const reloaded = new PublicationManager(new BuildManager(root));
  assert.equal((await reloaded.snapshot('sample')).active?.id, job.id);
  let state = await reloaded.snapshot('sample');
  for (let i = 0; i < 100 && state.job?.status === 'running'; i++) { await new Promise(resolve => setTimeout(resolve, 20)); state = await reloaded.snapshot('sample'); }
  assert.equal(state.job?.status, 'succeeded'); assert.match(state.job?.log ?? '', /mock prepare progress/);
  await builds.withSaveLock(async () => {});
  const interrupted: PublicationJob = { ...job, id, pid: 2147483647, status: 'running', startedAt: '9999' };
  await mkdir(reloaded.jobDirectory(id)); await reloaded.writeJob(interrupted);
  assert.equal((await reloaded.snapshot('sample')).job?.status, 'interrupted');
  await assert.rejects(manager.start('publish', '../bad', revision), /Invalid publication/);
  await assert.rejects(manager.start('publish', id, revision), /not found/);
});
test('orphaned publication process group keeps shared lock until descendants exit', async t => {
  const root = await fixture(t), builds = new BuildManager(root), lock = await builds.acquirePublicationLock();
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},400)'], { detached: true, stdio: 'ignore' });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  await atomicJson(builds.lockPath, { ...lock, pid: 2147483647, groupPid: child.pid });
  await assert.rejects(new BuildManager(root).withSaveLock(async () => {}), /active/);
  await new Promise(resolve => child.once('exit', resolve));
  await new BuildManager(root).withSaveLock(async () => {});
});
test('candidate preview resolves public absolute paths and blocks traversal, symlinks and foreign hosts', async t => {
  const root = await fixture(t), site = join(root, 'site');
  for (const d of ['sample', 'regions/sample', '_astro']) await mkdir(join(site, d), { recursive: true });
  await writeFile(join(site, 'sample/index.html'), '<script src="/_astro/app.js"></script>');
  await writeFile(join(site, '_astro/app.js'), 'viewer'); await writeFile(join(site, 'regions/sample/tile.avif'), 'tile');
  await writeFile(join(root, 'secret'), 'secret'); await symlink(join(root, 'secret'), join(site, 'secret'));
  const { server, origin } = await startPublicationPreview(site); t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  assert.match(await (await fetch(origin + '/sample')).text(), /_astro/);
  assert.equal(await (await fetch(origin + '/_astro/app.js')).text(), 'viewer');
  assert.equal(await (await fetch(origin + '/regions/sample/tile.avif')).text(), 'tile');
  for (const path of ['/secret', '/%2e%2e%2fsecret', '/%00']) assert.equal((await fetch(origin + path)).status, 404);
  const foreignHost = await new Promise<number | undefined>((resolve, reject) => { const req = httpRequest(origin + '/sample', { headers: { Host: 'evil.test' } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); });
  assert.equal(foreignHost, 403);
  assert.equal((await fetch(origin + '/p/s.js')).status, 200);
  assert.equal((await fetch(origin + '/sample', { headers: { origin: 'https://evil.test' } })).status, 403);
});
test('publication API enforces strict JSON fields and existing loopback origin rules', async () => {
  let starts = 0;
  const handler = createApi({ publications: { start: async () => { starts++; return { id }; }, snapshot: async () => ({ active: null, job: null }), preview: async () => ({ url: 'http://127.0.0.1:1/sample' }) } as unknown as PublicationManager });
  async function request(path: string, value?: unknown, origin = 'http://127.0.0.1:4322') {
    const req = Object.assign(Readable.from([JSON.stringify(value ?? {})]), { method: value ? 'POST' : 'GET', url: '/api/editor/publications' + path, headers: { host: '127.0.0.1:4322', origin, 'content-type': 'application/json' }, socket: { localPort: 4322, remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;
    let status = 0; const res = { writeHead: (code: number) => { status = code; }, end: () => {} } as unknown as ServerResponse;
    await handler(req, res, () => {}); return status;
  }
  assert.equal(await request('?region=sample'), 200);
  assert.equal(await request('?region=sample&region=other'), 400);
  assert.equal(await request('/prepare', { region: 'sample', revision: 'saved', command: 'deploy' }), 400);
  assert.equal(await request('/publish', { id, revision: 'saved' }, 'https://evil.test'), 403);
  assert.equal(starts, 0);
  assert.equal(await request('/prepare', { region: 'sample', revision: 'saved' }), 202);
  assert.equal(await request('/publish', { id, revision: 'saved' }), 202);
  assert.equal(await request('/preview', { id }), 200);
});
test('worker prepares without deploying, deploys explicitly, and preserves candidates on deployment failure', async t => {
  const { runPublicationWorker } = await import('../server/publication-worker.ts');
  const root = await fixture(t), builds = new BuildManager(root), manager = new PublicationManager(builds);
  const revision = (await readBuildWorld(root)).revision;
  const publication = { id, region: 'sample', directory: join(root, 'data/publications/releases', id), revision, areas: [], excluded: [], coverage: { painted: 1, draft: 2, raw: 3 }, files: 7, bytes: 10, path: '/sample' };
  let prepares = 0, deploys = 0;
  const core = { preparePublication: async () => { prepares++; return publication; }, deployPublication: async () => { deploys++; throw new Error('mock deployment failed'); } };
  async function run(action: 'prepare' | 'publish') {
    const lock = await builds.acquirePublicationLock();
    await mkdir(manager.jobDirectory(id), { recursive: true });
    await manager.writeJob({ id, region: 'sample', revision, action, ...(action === 'publish' ? { publicationId: id, publication } : {}), status: 'running', startedAt: new Date().toISOString(), log: '' });
    await writeFile(join(manager.jobDirectory(id), 'ready'), lock.token);
    await runPublicationWorker(root, id, core);
    return manager.readJob(id);
  }
  assert.equal((await run('prepare')).status, 'succeeded'); assert.equal(prepares, 1); assert.equal(deploys, 0);
  const failed = await run('publish'); assert.equal(failed.status, 'failed'); assert.equal(failed.publication?.id, id); assert.equal(deploys, 1);
  await builds.withSaveLock(async () => {});
  await mkdir(publication.directory, { recursive: true });
  await atomicJson(join(publication.directory, 'publication.json'), { ...publication, revision: '0'.repeat(64) });
  await assert.rejects(manager.start('publish', id, revision), /stale/);
  await builds.withSaveLock(async () => {});
});
test('status recovery rereads a terminal publication after a stale running read', async t => {
  const root = await fixture(t), manager = new PublicationManager(new BuildManager(root));
  const publication = { id, region: 'sample', directory: join(root, 'candidate'), revision: '1'.repeat(64), areas: ['sample'], excluded: [], coverage: { painted: 1, draft: 0, raw: 0 }, files: 4, bytes: 100, path: '/sample', url: 'https://example.test/sample' };
  const running: PublicationJob = { id, region: 'sample', revision: publication.revision, action: 'prepare', status: 'running', pid: 2147483647, startedAt: new Date().toISOString(), log: '' };
  const completed: PublicationJob = { ...running, status: 'succeeded', finishedAt: new Date().toISOString(), publication };
  await mkdir(manager.jobDirectory(id), { recursive: true });
  await manager.writeJob(running);
  const read = manager.readJob.bind(manager);
  let reads = 0;
  manager.readJob = async value => {
    if (++reads === 1) { await manager.writeJob(completed); return { ...running }; }
    return read(value);
  };
  const snapshot = await manager.snapshot('sample');
  assert.equal(snapshot.active, null);
  assert.deepEqual(snapshot.job, completed);
  assert.deepEqual(await read(id), completed);
  assert.equal(reads, 2);
});

test('R2 preview maps versioned viewer/map URLs and root pages without exposing candidate metadata', async t => {
  const root = await fixture(t), candidate = join(root, 'release'), site = join(candidate, 'site');
  await mkdir(join(site, '_astro'), { recursive: true }); await mkdir(join(candidate, 'regions/sample/data'), { recursive: true });
  await writeFile(join(candidate, 'publication.json'), JSON.stringify({ format: 'r2-region-v1', id }));
  await writeFile(join(site, 'sample.html'), '<script src="/releases/' + id + '/site/_astro/app.js"></script>');
  await writeFile(join(site, '_astro/app.js'), 'viewer'); await writeFile(join(candidate, 'regions/sample/data/world.json'), '{}');
  const { server, origin } = await startPublicationPreview(site); t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  assert.equal((await fetch(origin + '/sample')).status, 200);
  assert.equal(await (await fetch(origin + `/releases/${id}/site/_astro/app.js`)).text(), 'viewer');
  assert.equal(await (await fetch(origin + `/releases/${id}/regions/sample/data/world.json`)).text(), '{}');
  for (const path of [`/releases/${id}/publication.json`, `/releases/${id}/sources/secret`, '/releases/00000000-0000-4000-8000-000000000000/site/_astro/app.js']) assert.equal((await fetch(origin + path)).status, 404);
  assert.equal((await fetch(origin + `/releases/${id}/site/_astro/app.js`, { method: 'HEAD' })).status, 200);
});

test('R2 preview rejects a symlinked regions root before and after server startup', async t => {
  const root = await fixture(t), candidate = join(root, 'release'), site = join(candidate, 'site'), regions = join(candidate, 'regions'), external = join(root, 'external');
  await mkdir(site, { recursive: true }); await mkdir(external);
  await writeFile(join(candidate, 'publication.json'), JSON.stringify({ format: 'r2-region-v1', id }));
  await writeFile(join(external, 'sentinel.txt'), 'external secret');
  await symlink(external, regions);
  const { server, origin } = await startPublicationPreview(site); t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const url = origin + `/releases/${id}/regions/sentinel.txt`;
  assert.equal((await fetch(url)).status, 404, 'preexisting symlink root must not expose external files');
  await rm(regions); await mkdir(regions); await writeFile(join(regions, 'sentinel.txt'), 'candidate asset');
  assert.equal(await (await fetch(url)).text(), 'candidate asset');
  await rm(regions, { recursive: true }); await symlink(external, regions);
  const swapped = await fetch(url);
  assert.equal(swapped.status, 404, 'root swapped after startup must not become trusted');
  assert.doesNotMatch(await swapped.text(), /external secret/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BuildManager } from '../../editor/server/builds.ts';

async function until(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Process fixture timed out');
}

test('interrupted CLI retains its publication lock while an orphaned subprocess is alive', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'publication-cli-'));
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  await mkdir(join(root, 'shared/src'), { recursive: true });
  await writeFile(join(root, 'shared/src/world.json'), await readFile(join(repo, 'shared/src/world.json')));
  const worker = join(root, 'worker.mjs'), leaf = join(root, 'leaf.mjs'), cli = join(root, 'cli.ts');
  await writeFile(leaf, `import { access, writeFile } from 'node:fs/promises';
const root = process.argv[2];
await writeFile(root + '/leaf-started', String(process.pid));
for (;;) { try { await access(root + '/release'); break; } catch {} await new Promise(resolve => setTimeout(resolve, 20)); }
`);
  await writeFile(worker, `import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
const root = process.argv[2], id = process.argv[3];
for (;;) { try { await access(root + '/data/editor/publications/' + id + '/ready'); break; } catch {} await new Promise(resolve => setTimeout(resolve, 20)); }
spawn(process.execPath, [${JSON.stringify(leaf)}, root], { stdio: 'ignore' }).unref();
`);
  const moduleUrl = (path: string) => JSON.stringify(pathToFileURL(join(repo, path)).href);
  await writeFile(cli, `import { runPublicationCliJob } from ${moduleUrl('pipeline/src/publication-cli.ts')};
import { BuildManager, readBuildWorld } from ${moduleUrl('editor/server/builds.ts')};
import { PublicationManager } from ${moduleUrl('editor/server/publications.ts')};
const root = process.argv[2], saved = await readBuildWorld(root);
await runPublicationCliJob(new PublicationManager(new BuildManager(root), ${JSON.stringify(worker)}), 'prepare', Object.keys(saved.world.regions)[0], saved.revision, () => {});
`);
  const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const child = spawn(process.execPath, ['--import', loader, cli, root], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = ''; child.stderr.on('data', bytes => { errors += bytes.toString(); });
  let leafPid: number | undefined;
  t.after(async () => { child.kill(); if (leafPid) { try { process.kill(leafPid, 'SIGKILL'); } catch {} } await rm(root, { recursive: true, force: true }); });
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`CLI fixture exited: ${errors}`);
    try { leafPid = Number(await readFile(join(root, 'leaf-started'), 'utf8')); return true; } catch { return false; }
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM'); await exited;
  const manager = new BuildManager(root);
  await assert.rejects(manager.withSaveLock(async () => {}), /Another build or configuration save is active/);
  process.kill(leafPid!, 0);
  await writeFile(join(root, 'release'), '');
  await until(async () => {
    try { await manager.withSaveLock(async () => {}); return true; }
    catch (error) { if ((error as { status?: number }).status === 409) return false; throw error; }
  });
});

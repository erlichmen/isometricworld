import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BuildManager, atomicJson, readJson, type BuildInput } from './builds.ts';

const [root, id, stage] = process.argv.slice(2);
if (!['fetch', 'ground', 'scene', 'render', 'paint', 'classify'].includes(stage)) throw new Error('Invalid build stage');
const manager = new BuildManager(root), directory = manager.jobDirectory(id);
// A stage cannot write pipeline data until its process-group ownership is durable.
for (let i = 0; ; i++) {
  try { await access(join(directory, `${stage}.ready`)); break; }
  catch { if (i >= 100) throw new Error('Stage startup was interrupted.'); await new Promise(resolve => setTimeout(resolve, 50)); }
}
const lock = await readJson<{ id: string; childPid: number }>(manager.lockPath);
if (lock.id !== id || lock.childPid !== process.pid) throw new Error('Stage ownership was lost');
const job = await manager.readJob(id);
const quick = stage === 'paint' && job.mode && job.mode !== 'final';
const script = join(root, 'pipeline/src', `${quick ? 'paint-preview' : stage}.ts`);
const input = await readJson<BuildInput>(join(directory, 'input.json'));
const [south, west, north, east] = input.area.bbox;
const styleFile = join(directory, 'style.json');
if (stage === 'paint' && job.mode === 'tiles' && !input.tiles?.length) throw new Error('No selected tiles were recorded');
if (stage === 'render' && input.style) await atomicJson(styleFile, input.style);
const renderArgs = input.render ? ['--backend', input.render.backend, '-j', String(input.render.workers), '--cpu-threads', String(input.render.threads)] : [];
const args = stage === 'fetch' && input.refreshOsm ? ['--refresh-osm'] : stage === 'render' ? [...renderArgs, ...(input.style ? ['--style-file', styleFile] : []), '--force', '--detail'] : stage === 'classify' ? ['--output', styleFile]
  : stage === 'paint' ? [...(quick ? ['--mode', job.mode!] : ['--center', `${(south + north) / 2},${(west + east) / 2}`]), '--style-file', styleFile, '--output', manager.paintDirectory(job)] : [];
process.argv = [process.execPath, script, job.area, ...args, ...(stage === 'paint' && job.mode === 'tiles' ? ['--tiles', join(directory, 'tiles.json')] : [])];
try { await import(pathToFileURL(script).href); }
finally { process.disconnect?.(); }

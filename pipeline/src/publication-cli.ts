import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { BuildManager, readBuildWorld } from '../../editor/server/builds.ts';
import { PublicationManager } from '../../editor/server/publications.ts';
import { ROOT } from './paths.ts';
import { readPublication } from './publication.ts';

/** The detached worker retains the shared lock if the CLI or its terminal closes. */
export async function runPublicationCliJob(manager: PublicationManager, action: 'prepare' | 'publish', value: string, revision: string, log: (message: string) => void = console.log) {
  const started = await manager.start(action, value, revision);
  let offset = 0;
  for (;;) {
    const snapshot = await manager.snapshot(started.region);
    const job = await manager.readJob(started.id);
    const output = await readFile(join(manager.jobDirectory(job.id), 'output.log'), 'utf8');
    if (output.length > offset) { log(output.slice(offset).trimEnd()); offset = output.length; }
    if (job.status === 'succeeded' && job.publication) return job.publication;
    if (job.status !== 'running') throw new Error(job.message ?? 'Publication worker stopped');
    // snapshot recovers interrupted workers while preserving locks held by live descendants.
    if (!snapshot.active) throw new Error('Publication worker stopped');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

export async function publishStatic(args: string[], root = ROOT) {
  const deploying = args.includes('--deploy');
  const values = args.filter(argument => !argument.startsWith('--'));
  if (values.length > 1) throw new Error('Pass exactly one region or publication identifier');
  const value = values[0];
  if (!value) throw new Error(deploying ? 'Pass a prepared publication id: npm run deploy -- <id>' : 'Pass a saved region: npm run publish -- <region> [--prepare-only]');
  const allowed = ['--deploy', '--prepare-only', '--yes'];
  if (args.some(argument => argument.startsWith('--') && !allowed.includes(argument))) throw new Error('Unknown publication option');
  if (deploying && args.includes('--prepare-only')) throw new Error('--deploy and --prepare-only cannot be combined');
  const manager = new PublicationManager(new BuildManager(root));
  const saved = await readBuildWorld(root);
  const publication = deploying ? await readPublication(root, value) : await runPublicationCliJob(manager, 'prepare', value, saved.revision);
  console.log(`Prepared ${publication.id}: ${publication.path}, ${publication.files} files`);
  console.log('Preview: open the editor (npm run editor), select this region, then Preview publication.');
  if (args.includes('--prepare-only')) return;
  if (!args.includes('--yes')) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try { if (!/^y(es)?$/i.test((await terminal.question('Publish this region to R2? [y/N] ')).trim())) return; }
    finally { terminal.close(); }
  }
  const deployed = await runPublicationCliJob(manager, 'publish', publication.id, saved.revision);
  console.log(`Published ${deployed.url}`);
}

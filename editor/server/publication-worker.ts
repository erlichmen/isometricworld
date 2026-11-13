import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BuildManager, readBuildWorld, readJson } from './builds.ts';
import { PublicationManager } from './publications.ts';
import type { Publication } from '../../pipeline/src/publication.ts';

type PublicationCore = {
  preparePublication(root: string, region: string, log: (line: string) => void): Promise<Publication>;
  deployPublication(root: string, id: string, log: (line: string) => void): Promise<Publication>;
};
export async function runPublicationWorker(root: string, id: string, core?: PublicationCore) {
  const builds = new BuildManager(root), manager = new PublicationManager(builds);
  const directory = manager.jobDirectory(id);
  let job = await manager.readJob(id), token: string | undefined;
  try {
    for (let i = 0; ; i++) {
      try { await access(join(directory, 'ready')); break; }
      catch { if (i >= 100) throw new Error('Publication startup interrupted'); await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    token = await readFile(join(directory, 'ready'), 'utf8');
    const lock = await readJson<{ pid: number; token: string }>(builds.lockPath);
    if (lock.pid !== process.pid || lock.token !== token) { token = undefined; throw new Error('Publication ownership lost'); }
    if ((await readBuildWorld(root)).revision !== job.revision) throw new Error('Configuration changed. Prepare again.');
    core ??= await import('../../pipeline/src/publication.ts');
    job.publication = job.action === 'prepare' ? await core.preparePublication(root, job.region, console.log) : await core.deployPublication(root, job.publicationId!, console.log);
    job.status = 'succeeded';
  } catch (error) { job.status = 'failed'; job.message = (error as Error).message; console.error(job.message); }
  finally { job.finishedAt = new Date().toISOString(); await manager.writeJob(job); if (token) await builds.release(token); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await runPublicationWorker(process.argv[2], process.argv[3]);

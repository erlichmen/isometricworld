import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, open, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Publication } from '../../pipeline/src/publication.ts';
import { atomicJson, BUILD_ID, buildGroupAlive, BuildManager, readBuildWorld, readJson } from './builds.ts';
import { EditorError } from './store.ts';
import { startPublicationPreview } from './publication-preview.ts';

export type PublicationJob = { id: string; region: string; revision: string; action: 'prepare' | 'publish'; publicationId?: string; status: 'running' | 'succeeded' | 'failed' | 'interrupted'; startedAt: string; finishedAt?: string; message?: string; pid?: number; publication?: Publication; log: string };
export type PublicationSnapshot = { active: PublicationJob | null; job: PublicationJob | null };
export function publicationAlive(pid?: number) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } }
function regionId(value: unknown): asserts value is string { if (typeof value !== 'string' || value.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) throw new EditorError('Invalid region identifier'); }
export class PublicationManager {
  readonly directory: string;
  private previews = new Map<string, Awaited<ReturnType<typeof startPublicationPreview>>>();
  constructor(readonly builds = new BuildManager(), private worker = fileURLToPath(new URL('./publication-worker.ts', import.meta.url))) { this.directory = join(builds.directory, 'publications'); }
  jobDirectory(id: string) { if (!BUILD_ID.test(id)) throw new EditorError('Invalid publication job identifier'); return join(this.directory, id); }
  private async candidate(id: string) {
    const { readPublication } = await import('../../pipeline/src/publication.ts');
    try { return await readPublication(this.builds.root, id); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new EditorError('Prepared publication was not found. Prepare again.', 404); throw error; }
  }
  async readJob(id: string) { return readJson<PublicationJob>(join(this.jobDirectory(id), 'job.json')); }
  async writeJob(job: PublicationJob) { await atomicJson(join(this.jobDirectory(job.id), 'job.json'), job); }
  async snapshot(region?: string): Promise<PublicationSnapshot> {
    if (region !== undefined) regionId(region);
    const ids = await readdir(this.directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    let active: PublicationJob | null = null, latest: PublicationJob | null = null;
    for (const id of ids.filter(id => BUILD_ID.test(id))) {
      let job = await this.readJob(id);
      if (job.status === 'running') {
        // A live descendant retains the lock even if its supervisor was interrupted.
        if (publicationAlive(job.pid) || buildGroupAlive(job.pid)) active = job;
        else {
          const lock = await readJson<{ pid: number; token: string }>(this.builds.lockPath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          if (!job.pid && lock && publicationAlive(lock.pid)) active = job;
          else {
            // The worker can finish between the first read and the liveness check.
            job = await this.readJob(id);
            if (job.status === 'running') { job.status = 'interrupted'; job.message = 'Publication worker stopped. Retry preparation or publishing.'; job.finishedAt = new Date().toISOString(); await this.writeJob(job); }
          }
        }
      }
      const log = await open(join(this.jobDirectory(id), 'output.log'), 'r').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (log) { try { const size = (await log.stat()).size; const bytes = Buffer.alloc(Math.min(size, 65536)); await log.read(bytes, 0, bytes.length, Math.max(0, size - bytes.length)); job.log = bytes.toString(); } finally { await log.close(); } }
      if ((!region || job.region === region) && (!latest || job.startedAt > latest.startedAt)) latest = job;
    }
    return { active, job: latest };
  }
  async start(action: 'prepare' | 'publish', value: unknown, revision: unknown) {
    if (action === 'prepare') regionId(value);
    else if (typeof value !== 'string' || !BUILD_ID.test(value)) throw new EditorError('Invalid publication identifier');
    if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) throw new EditorError('Invalid revision');
    const lock = await this.builds.acquirePublicationLock();
    let job: PublicationJob | undefined, child: ReturnType<typeof spawn> | undefined;
    try {
      const saved = await readBuildWorld(this.builds.root);
      if (saved.revision !== revision) throw new EditorError('Configuration changed on disk. Reload before publishing.', 409);
      let region = value as string;
      let candidate: Publication | undefined;
      if (action === 'publish') {
        const publication = candidate = await this.candidate(value as string);
        if (publication.revision !== revision) throw new EditorError('Publication configuration is stale. Prepare again.', 409);
        region = publication.region;
      }
      if (!Object.hasOwn(saved.world.regions, region)) throw new EditorError('Unknown saved region');
      job = { id: randomUUID(), region, revision, action, ...(action === 'publish' ? { publicationId: value as string, publication: candidate } : {}), status: 'running', startedAt: new Date().toISOString(), log: '' };
      await mkdir(this.jobDirectory(job.id), { recursive: true }); await this.writeJob(job);
      const output = await open(join(this.jobDirectory(job.id), 'output.log'), 'a');
      try {
        const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
        child = spawn(process.execPath, ['--import', loader, this.worker, this.builds.root, job.id], { cwd: this.builds.root, detached: true, stdio: ['ignore', output.fd, output.fd] });
        await new Promise<void>((resolve, reject) => { child!.once('spawn', resolve); child!.once('error', reject); });
      } finally { await output.close(); }
      job.pid = child.pid!; await this.writeJob(job);
      lock.pid = child.pid!; lock.groupPid = child.pid!;
      await atomicJson(this.builds.lockPath, lock);
      await writeFile(join(this.jobDirectory(job.id), 'ready'), lock.token);
      child.unref(); return job;
    } catch (error) {
      if (child?.pid && publicationAlive(child.pid)) { child.kill(); await new Promise(resolve => child!.once('exit', resolve)); }
      if (job) { job.status = 'failed'; job.message = (error as Error).message; await this.writeJob(job); }
      await this.builds.release(lock.token); throw error;
    }
  }
  async preview(id: string) {
    if (!BUILD_ID.test(id)) throw new EditorError('Invalid publication identifier');
    const publication = await this.candidate(id);
    await access(join(publication.directory, 'site/index.html'));
    let preview = this.previews.get(id);
    if (!preview) { preview = await startPublicationPreview(join(publication.directory, 'site')); this.previews.set(id, preview); }
    return { url: preview.origin + publication.path };
  }
}

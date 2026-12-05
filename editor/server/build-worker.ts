import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, appendFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicJson, buildGroupAlive, BuildManager, checkManifest, readBuildWorld, readJson, type BuildInput, type BuildStage } from './builds.ts';
import { paintStyleIdentity, validatePaintStyle, type PaintStyle } from '../../pipeline/src/paint-style.ts';
import { previewOverview } from './preview-tiles.ts';
import { mixedPreview } from './mixed-preview.ts';
import { parseCodexUsage, type CodexUsage } from '../../shared/src/codex-usage.ts';

const [root, id] = process.argv.slice(2);
const manager = new BuildManager(root), directory = manager.jobDirectory(id);
const input = await readJson<BuildInput>(join(directory, 'input.json'));
let job = await manager.readJob(id);
const usageByCall = new Map<string, CodexUsage>();
const log = async (message: string) => { await appendFile(join(directory, 'output.log'), `${new Date().toISOString()} ${message}\n`); };
async function revision() {
  if ((await readBuildWorld(root)).revision !== input.revision) throw new Error('Configuration changed during the build. Reload and retry.');
}
async function preview() {
  const manifest = (await checkManifest(root, job.area, input, true))!;
  if (!manifest.tiles?.length) throw new Error('Render produced no tiles. Draw a larger area and retry.');
  const { pyramid, sourceKey } = await mixedPreview(manager, job, input, manifest);
  const version = (job.previewVersion ?? 0) + 1;
  const temporary = join(directory, 'preview.tmp.webp');
  try {
    await (await previewOverview(join(directory, 'preview-source'), pyramid)).webp({ quality: 88 }).toFile(temporary);
    await rename(temporary, join(directory, 'preview.webp'));
  } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  job.credits = [...new Set([...job.credits, ...(Array.isArray(manifest.attributions) ? manifest.attributions.filter((s): s is string => typeof s === 'string') : []),
    ...(Object.keys(pyramid.painted ?? {}).length || pyramid.overview ? ['Painted with AI'] : [])])];
  await atomicJson(join(directory, `preview-tiles-${version}.json`), pyramid);
  await atomicJson(join(directory, 'preview-tiles.json'), pyramid);
  await atomicJson(join(directory, 'preview.json'), { label: 'Mixed painting preview', width: pyramid.width, height: pyramid.height, credits: job.credits, sourceManifest: `${job.area}/manifest.json` });
  job.previewUrl = `/api/editor/builds/${id}/preview.webp`;
  job.previewDziUrl = `/api/editor/builds/${id}/preview-v${version}.dzi`;
  job.previewGrid = { tiles: pyramid.tiles, minX: pyramid.minX, minY: pyramid.minY, tilePixels: pyramid.tilePixels, sourceKey };
  job.previewVersion = version;
  await manager.writeJob(job);
}

let token: string | undefined;
try {
  // The parent publishes our PID before releasing this startup barrier.
  for (let i = 0; ; i++) {
    try { await access(join(directory, 'ready')); break; }
    catch { if (i >= 100) throw new Error('Build startup was interrupted.'); await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  const lock = await readJson<{ id: string; token: string; pid: number; childPid?: number }>(manager.lockPath);
  if (lock.id !== id || lock.pid !== process.pid) throw new Error('Build ownership was lost.');
  token = lock.token;
  if (job.kind) { await revision(); await preview(); }
  for (const stage of (job.kind === 'classify' ? ['classify'] : job.kind === 'paint' ? ['classify', 'paint', 'preview'] : ['fetch', 'ground', 'scene', 'render', 'preview']) as BuildStage[]) {
    await revision();
    job.stage = stage; await manager.writeJob(job); await log(`Starting ${stage}`);
    const cachedStyle = stage === 'classify' && job.kind === 'paint' ? await manager.paintStyle(job.area, input) : null;
    if (stage === 'preview') await preview();
    else if (cachedStyle) { await atomicJson(join(directory, 'style.json'), cachedStyle); await log('Reusing saved local painting instructions'); }
    else {
      const child = spawn(process.execPath, ['--import', input.loader, fileURLToPath(new URL('./build-stage.ts', import.meta.url)), root, id, stage], { cwd: root, detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, CHROME_PATH: input.chrome } });
      let updates = Promise.resolve();
      let updateFailure: Error | undefined;
      child.on('message', message => {
        if (stage !== 'paint' && stage !== 'classify' && stage !== 'render') return;
        updates = updates.then(async () => {
          const event = message as { type?: string; callId?: string; usage?: unknown; completed?: number; total?: number; preview?: boolean } | null;
          if (event?.type === 'codex-usage') {
            const usage = parseCodexUsage(event.usage);
            if (!usage || typeof event.callId !== 'string' || !/^[a-f0-9-]{36}$/.test(event.callId)) throw new Error('Invalid Codex usage');
            usageByCall.set(event.callId, usage);
            job.codexUsage = [...usageByCall.values()].reduce((sum, n) => ({ inputTokens: sum.inputTokens + n.inputTokens, cachedInputTokens: sum.cachedInputTokens + n.cachedInputTokens, outputTokens: sum.outputTokens + n.outputTokens }), { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 });
            await manager.writeJob(job); return;
          }
          if (stage !== 'paint') return;
          if (!event || event.type !== 'paint-progress' || !Number.isSafeInteger(event.completed) || !Number.isSafeInteger(event.total)
            || event.completed! < 0 || event.total! < event.completed! || typeof event.preview !== 'boolean') throw new Error('Invalid painting progress');
          job.progress = { completed: event.completed!, total: event.total! };
          if (event.preview) await preview();
          else await manager.writeJob(job);
        }).catch(error => { updateFailure ??= error; });
      });
      const completion = new Promise<Error | null>(resolve => {
        child.once('error', resolve);
        child.once('exit', (code, signal) => resolve(code === 0 ? null : new Error(`${stage} failed (${signal ?? `exit ${code}`}). Check the build log.`)));
      });
      // Keep the stage PID on disk if this worker is interrupted.
      lock.childPid = child.pid;
      try {
        await atomicJson(manager.lockPath, lock);
        await appendFile(join(directory, `${stage}.ready`), '');
        const failure = await completion;
        await updates;
        if (updateFailure) throw updateFailure;
        if (failure) throw failure;
      } finally {
        // A failed lock write or exited CLI must not release live descendant writers.
        await completion;
        await updates;
        while (buildGroupAlive(child.pid)) await new Promise(resolve => setTimeout(resolve, 100));
        delete lock.childPid; await atomicJson(manager.lockPath, lock);
      }
    }
    await revision();
    if (stage === 'classify') {
      const style = await readJson<PaintStyle>(join(directory, 'style.json'));
      validatePaintStyle(style);
      await manager.writePaintStyle(job.area, input, style);
      job.style = style;
      job.styleHash = createHash('sha256').update(paintStyleIdentity(style)).digest('hex');
      await log(`Local painting instructions: ${style.instructions}`);
    }
    job.completedStages.push(stage); await manager.writeJob(job); await log(`Completed ${stage}`);
  }
  if (job.kind === 'paint' && (!job.mode || job.mode === 'final')) {
    await atomicJson(join(root, 'data/derived', job.area, 'paint-selection.json'), { styleHash: job.styleHash, bbox: input.area.bbox, camera: input.camera });
  }
  job.status = 'succeeded'; job.previewUrl = `/api/editor/builds/${id}/preview.webp`;
} catch (error) {
  job.status = 'failed'; job.message = error instanceof Error ? error.message : 'Build failed'; await log(job.message);
} finally {
  job.finishedAt = new Date().toISOString(); await manager.writeJob(job);
  if (token) await manager.release(token);
}

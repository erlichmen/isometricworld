import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { BuildManager, type BuildJob, type BuildInput } from '../server/builds.ts';
import { mixedPreview, renderIdentity } from '../server/mixed-preview.ts';
import { renderPreviewTile } from '../server/preview-tiles.ts';
import { paintStyleIdentity } from '../../pipeline/src/paint-style.ts';

test('mixed snapshots prioritize ready tiles over area drafts and raw gaps, preserve versions and reject stale styles', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mixed-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new BuildManager(root), base = join(root, 'data/derived/sample');
  for (const dir of ['render', 'height']) await mkdir(join(base, dir), { recursive: true });
  const manifest = { tiles: [{ x: -1, y: 2 }, { x: 0, y: 2 }] };
  await writeFile(join(base, 'manifest.json'), JSON.stringify(manifest));
  const image = (background: string, size = 1024) => sharp({ create: { width: size, height: size, channels: 3, background } }).png();
  for (const tile of manifest.tiles) {
    await image('#ff0000').toFile(join(base, 'render', `${tile.x}_${tile.y}.png`));
    await image('#000000', 256).toFile(join(base, 'height', `${tile.x}_${tile.y}.png`));
  }
  const style = { instructions: 'Fixture style', evidence: [], uncertainties: [] };
  const styleHash = createHash('sha256').update(paintStyleIdentity(style)).digest('hex');
  const input: BuildInput = { root, revision: 'saved', area: { title: 'Sample', region: 'sample', bbox: [0, 0, 0.01, 0.01] }, camera: {}, chrome: '', loader: '', renderKey: await renderIdentity(root, 'sample') };
  async function job(n: number, mode: BuildJob['mode']) {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const job: BuildJob = { id, area: 'sample', region: 'sample', title: 'Sample', kind: 'paint', mode, status: 'running', stage: 'paint', completedStages: [], startedAt: new Date().toISOString(), log: '', credits: [], style, styleHash };
    await mkdir(join(manager.jobDirectory(id), 'art'), { recursive: true });
    await manager.writeJob(job); await writeFile(join(manager.jobDirectory(id), 'input.json'), JSON.stringify(input));
    return job;
  }
  const draft = await job(1, 'draft'), detail = await job(2, 'tiles'), current = await job(3, 'tiles');
  await image('#00ff00').toFile(join(manager.paintDirectory(draft), 'preview.png'));
  await writeFile(join(manager.paintDirectory(draft), 'framing.json'), JSON.stringify({ span: 2, originX: -1, originY: 2 }));
  await mkdir(join(manager.paintDirectory(detail), 'paint'));
  const detailedFile = join(manager.paintDirectory(detail), 'paint/-1_2.png');
  await image('#0000ff').toFile(detailedFile);
  const first = await mixedPreview(manager, current, input, manifest);
  const snapshotBase = join(manager.jobDirectory(current.id), 'preview-source');
  const pixel = async (p: typeof first.pyramid, column: number) => [...(await sharp(await renderPreviewTile(snapshotBase, p, p.maxLevel, column, 0)).removeAlpha().raw().toBuffer()).subarray(0, 3)];
  assert.deepEqual(await pixel(first.pyramid, 0), [0, 0, 255]);
  assert.deepEqual(await pixel(first.pyramid, 2), [0, 255, 0]);
  const bytes = await readFile(join(snapshotBase, first.pyramid.painted!['-1_2']));
  await image('#ffffff').toFile(detailedFile);
  const second = await mixedPreview(manager, current, input, manifest);
  assert.deepEqual(await pixel(second.pyramid, 0), [255, 255, 255]);
  assert.deepEqual(await pixel(first.pyramid, 0), [0, 0, 255], 'older image versions remain immutable');
  assert.deepEqual(await readFile(join(snapshotBase, first.pyramid.painted!['-1_2'])), bytes);
  draft.styleHash = 'a'.repeat(64); await manager.writeJob(draft);
  const withoutDraft = await mixedPreview(manager, current, input, manifest);
  assert.deepEqual(await pixel(withoutDraft.pyramid, 2), [255, 0, 0], 'raw gaps stay raw when no compatible draft exists');
  await writeFile(join(manager.jobDirectory(detail.id), 'input.json'), JSON.stringify({ ...input, camera: { headingDeg: 99 } }));
  const stale = await mixedPreview(manager, current, input, manifest);
  assert.deepEqual(await pixel(stale.pyramid, 0), [255, 0, 0], 'wrong camera is never mixed in');
  await writeFile(join(manager.jobDirectory(detail.id), 'input.json'), JSON.stringify({ ...input, renderKey: 'stale' }));
  const changedRender = await mixedPreview(manager, current, input, manifest);
  assert.deepEqual(await pixel(changedRender.pyramid, 0), [255, 0, 0], 'changed render provenance is excluded even with the same camera');
  const legacy = await job(4, 'test');
  await image('#ffff00').toFile(join(manager.paintDirectory(legacy), 'preview.png'));
  await writeFile(join(manager.paintDirectory(legacy), 'framing.json'), JSON.stringify({ span: 1, originX: -1, originY: 2, tile: { x: -1, y: 2 } }));
  const restored = await mixedPreview(manager, current, input, manifest);
  assert.deepEqual(await pixel(restored.pyramid, 0), [255, 255, 0], 'saved legacy style-test artwork remains readable and mixed');
});

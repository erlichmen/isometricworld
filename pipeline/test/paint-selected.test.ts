import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdir, mkdtemp, writeFile, readFile, rm, access, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

test('real selected painter calls the fake CLI only for chosen tiles, restores signs and preserves final art', async t => {
  const root = await mkdtemp(join(tmpdir(), 'selected-painter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  await cp(join(repo, 'pipeline/src'), join(root, 'pipeline/src'), { recursive: true });
  await cp(join(repo, 'shared/src'), join(root, 'shared/src'), { recursive: true });
  await symlink(join(repo, 'node_modules'), join(root, 'node_modules'));
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  const base = join(root, 'data/derived/rothschild'), output = join(root, 'preview');
  for (const dir of ['render', 'height', 'signs', 'paint']) await mkdir(join(base, dir), { recursive: true });
  await mkdir(join(root, 'pipeline/style'));
  const image = (color: string, size = 1024) => sharp({ create: { width: size, height: size, channels: 3, background: color } }).png();
  for (const name of ['reference.png', 'trees.png']) await image('#aaaaaa', 8).toFile(join(root, 'pipeline/style', name));
  const tiles = [{ x: -1, y: 2 }, { x: 0, y: 2 }, { x: 1, y: 2 }];
  await writeFile(join(base, 'manifest.json'), JSON.stringify({ tiles }));
  for (const tile of tiles) {
    await image('#aabbcc').toFile(join(base, 'render', `${tile.x}_${tile.y}.png`));
    await image('#445500', 256).toFile(join(base, 'height', `${tile.x}_${tile.y}.png`));
    await image('#ff0000').toFile(join(base, 'signs', `${tile.x}_${tile.y}.png`));
  }
  const style = join(root, 'style.json'), selection = join(root, 'tiles.json'), log = join(root, 'calls.jsonl');
  await writeFile(style, JSON.stringify({ instructions: 'Preserve mapped geometry', evidence: [], uncertainties: [] }));
  await writeFile(selection, JSON.stringify([tiles[2], tiles[0]]));
  await writeFile(join(base, 'paint/precious.png'), 'keep');
  const fake = join(root, 'fake-codex');
  await writeFile(fake, `#!${process.execPath}\nimport fs from 'node:fs';process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(process.env.PAINT_TEST_LOG,JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)})+'\\n');fs.copyFileSync('input.png','out.png');});\n`, { mode: 0o755 });
  await assert.rejects(promisify(execFile)(process.execPath, ['--import', import.meta.resolve('tsx'), join(root, 'pipeline/src/paint-preview.ts'), 'rothschild', '--mode', 'test', '--style-file', style, '--output', output],
    { cwd: root, env: { ...process.env, CODEX_PATH: fake, PAINT_TEST_LOG: log }, timeout: 20_000 }), /Usage: paint-preview/);
  await assert.rejects(access(log), 'retired style tests must not invoke image generation');
  await promisify(execFile)(process.execPath, ['--import', import.meta.resolve('tsx'), join(root, 'pipeline/src/paint-preview.ts'), 'rothschild', '--mode', 'tiles', '--tiles', selection, '--style-file', style, '--output', output],
    { cwd: root, env: { ...process.env, CODEX_PATH: fake, PAINT_TEST_LOG: log }, timeout: 20_000 });
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.ok(calls[0].cwd.endsWith('/tiles/-1_2') && calls[1].cwd.endsWith('/tiles/1_2'));
  assert.equal(calls[0].args.filter((v: string) => v === '-i').length, 4);
  for (const tile of [tiles[0], tiles[2]]) {
    const pixels = await sharp(join(output, 'paint', `${tile.x}_${tile.y}.png`)).removeAlpha().raw().toBuffer();
    assert.deepEqual([...pixels.subarray(0, 3)], [255, 0, 0], 'exact sign pass is restored after painting');
  }
  await assert.rejects(access(join(output, 'paint/0_2.png')));
  assert.equal(await readFile(join(base, 'paint/precious.png'), 'utf8'), 'keep');
});

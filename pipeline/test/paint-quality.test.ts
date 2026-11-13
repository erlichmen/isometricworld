import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasDarkPatch, PaintQualityError, writeCheckedPaint } from "../src/paint-quality.ts";

const image = (background: string) => sharp({ create: { width: 1024, height: 1024, channels: 3, background } });

test("dark uniform sea is accepted when its source is equally dark", async () => {
  const sea = await image("#102030").png().toBuffer();
  assert.equal(await hasDarkPatch(sea, sea), false);
});

test('near-black empty padding does not trigger on resampling fringes', async () => {
  const padding = await image('#010101').png().toBuffer();
  const black = await image('#000000').png().toBuffer();
  assert.equal(await hasDarkPatch(black, padding), false);
  assert.equal(await hasDarkPatch(black, await image('#102030').png().toBuffer()), true, 'visible dark terrain still rejects a black replacement');
});

test("all-black art is rejected even when its source has no edges", async () => {
  assert.equal(await hasDarkPatch(await image("#000000").png().toBuffer(), await image("#8899aa").png().toBuffer()), true);
});

test("grayscale black PNGs are checked as three-channel colour", async () => {
  const black = await image("#000000").greyscale().png().toBuffer();
  assert.equal(await hasDarkPatch(black, await image("#8899aa").png().toBuffer()), true);
});

test("a black band is rejected despite an otherwise bright preview", async () => {
  const input = await image("#ccddee").png().toBuffer();
  const band = await sharp({ create: { width: 1024, height: 128, channels: 3, background: "#000000" } }).png().toBuffer();
  const out = await image("#ccddee").composite([{ input: band, left: 0, top: 0 }]).png().toBuffer();
  assert.equal(await hasDarkPatch(out, input), true);
});

test("the save boundary rejects all three failed QA attempts without writing art", async t => {
  const root = await mkdtemp(join(tmpdir(), "paint-quality-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "input.png"), painted = join(root, "out.png"), destination = join(root, "saved.png");
  await image("#ccddee").png().toFile(input);
  await image("#000000").png().toFile(painted);
  const qa = { texture: 0.1, score: 0.1, identity: 0.1, scale: 1, dx: 0, dy: 0 };
  for (let attempt = 1; attempt <= 3; attempt++) {
    await assert.rejects(writeCheckedPaint(input, painted, destination, qa), PaintQualityError);
    assert.equal(existsSync(destination), false);
  }
  await image("#ccddee").png().toFile(painted);
  for (let attempt = 1; attempt <= 3; attempt++) {
    await assert.rejects(writeCheckedPaint(input, painted, destination, qa), /does not follow the render/);
    assert.equal(existsSync(destination), false);
  }
  await writeCheckedPaint(input, painted, destination, { ...qa, score: 0.8, identity: 0.8 });
  assert.equal(existsSync(destination), true);
  await assert.rejects(writeCheckedPaint(input, painted, join(root, "missing", "saved.png"), { ...qa, score: 0.8, identity: 0.8 }),
    error => error instanceof Error && !(error instanceof PaintQualityError));
});

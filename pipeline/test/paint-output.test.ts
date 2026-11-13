import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectedPaintDirectory } from "../src/paint-output.ts";

test("export follows only a validated selected final style, preserving legacy fallback", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paint-output-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = { bbox: [32, 34, 32.01, 34.01], camera: { region: "sample", headingDeg: 30 } };
  assert.equal(selectedPaintDirectory(directory, manifest), join(directory, "paint"));
  const styleHash = "a".repeat(64), selected = join(directory, "paint-styles", styleHash, "paint");
  const save = (value: unknown) => writeFile(join(directory, "paint-selection.json"), JSON.stringify(value));
  await save({ styleHash, ...manifest });
  assert.throws(() => selectedPaintDirectory(directory, manifest), /missing/);
  await mkdir(selected, { recursive: true });
  assert.equal(selectedPaintDirectory(directory, manifest), selected);
  await save({ styleHash: "../escape", ...manifest });
  assert.throws(() => selectedPaintDirectory(directory, manifest), /invalid/);
  await save({ styleHash, ...manifest, camera: { ...manifest.camera, headingDeg: 50 } });
  assert.throws(() => selectedPaintDirectory(directory, manifest), /provenance/);
});

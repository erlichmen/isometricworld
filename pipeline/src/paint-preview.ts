import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { openArea } from "./areas.ts";
import { DERIVED, PIPELINE, readJson, writeAtomic } from "./paths.ts";
import { withPaintedSigns } from './paint-signs.ts';
import { codex } from "./paint-codex.ts";
import { hasDarkPatch, writeCheckedPaint } from "./paint-quality.ts";
import { preparePaintInput, type RenderTile } from "./paint-input.ts";
import { paintPrompt } from "./paint-prompt.ts";
import { validatePaintStyle } from "./paint-style.ts";
import { selectedPaintTiles } from "../../shared/src/paint-tiles.ts";
import { register } from "./register.ts";

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    tiles: { type: "string" }, mode: { type: "string" }, "style-file": { type: "string" }, output: { type: "string" },
  } });
  const name = positionals[0], mode = values.mode;
  if (!name || (mode !== "draft" && mode !== "test" && mode !== "tiles") || !values["style-file"] || !values.output)
    throw new Error("Usage: paint-preview.ts <area> --mode draft|test|tiles [--tiles <json-file>] --style-file <style.json> --output <directory>");
  const title = openArea(name).title, output = resolve(values.output), style: unknown = readJson(values["style-file"]);
  validatePaintStyle(style);
  const paintStyle = style;
  mkdirSync(output, { recursive: true });
  const manifest = readJson<{ tiles: RenderTile[] }>(join(DERIVED, name, "manifest.json"));
  const selected = mode === 'tiles' ? selectedPaintTiles(values.tiles ? readJson(values.tiles) : undefined, manifest.tiles) : undefined;
  if (values.tiles && mode !== 'tiles') throw new Error('--tiles requires selected-tile mode');
  const report = (completed: number, preview: boolean) => {
    if (process.connected) process.send?.({ type: "paint-progress", completed, total: selected?.length ?? 1, preview }, () => {});
  };
  report(0, false);
  for (const [index, tile] of (selected ?? [undefined]).entries()) {
    const work = tile ? join(output, 'tiles', `${tile.x}_${tile.y}`) : output;
    mkdirSync(work, { recursive: true });
    await paintOne(work, tile ? [tile] : manifest.tiles, mode === 'draft' ? 'draft' : 'test');
    if (tile) {
      mkdirSync(join(output, 'paint'), { recursive: true });
      await writeAtomic(sharp(join(work, 'preview.png')).png(), join(output, 'paint', `${tile.x}_${tile.y}.png`));
    }
    report(index + 1, true);
  }
  console.log(output);

  async function paintOne(work: string, tiles: RenderTile[], framingMode: 'draft' | 'test') {
    const framing = await preparePaintInput(join(DERIVED, name), tiles, work, framingMode);
    copyFileSync(join(PIPELINE, "style", "reference.png"), join(work, "style.png"));
    copyFileSync(join(PIPELINE, "style", "trees.png"), join(work, "trees.png"));
    writeFileSync(join(work, "framing.json"), JSON.stringify({ mode: framingMode, ...framing }));
    const art = join(work, "out.png");
    rmSync(art, { force: true });
    const prompt = paintPrompt(title, art, paintStyle, "", mode === "draft"
      ? `Whole-area overview reduced to 1024 pixels; covers ${framing.span} render tiles across. Keep the full extent and simplify details at this overview scale.`
      : "One full-resolution 1024-pixel render tile, ~256 m across.");
    const log = await codex(work, prompt);
    if (!existsSync(art)) throw new Error(`Codex produced no preview.\n${log}`);
    const meta = await sharp(art).metadata();
    if (meta.width !== 1024 || meta.height !== 1024) throw new Error("Preview must be exactly 1024×1024 pixels");
    if (await hasDarkPatch(art, join(work, "input.png"))) throw new Error("Preview has a black band or patch absent from the render");
    const qa = await register(join(work, "input.png"), art);
    writeFileSync(join(work, "qa.json"), JSON.stringify(qa));
    await writeCheckedPaint(join(work, "input.png"), art, join(work, "preview.png"), qa);
    await writeAtomic((await withPaintedSigns(sharp(join(work, 'preview.png')), join(work, 'signs.png'))).png(), join(work, 'preview.png'));
  }
}

await main();

import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openArea } from "./areas.ts";
import { DERIVED, RAW, readJson } from "./paths.ts";
import { codex } from "./paint-codex.ts";
import { preparePaintInput, type RenderTile } from "./paint-input.ts";
import { classificationPrompt, reviewedClassification, summarizeTags } from "./paint-style.ts";
import { REGIONS } from './places.ts';

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { output: { type: "string" } } });
  const name = positionals[0];
  if (!name || !values.output) throw new Error("Usage: classify.ts <area> --output <style.json>");
  const area = openArea(name), output = resolve(values.output), work = join(dirname(output), "classification");
  mkdirSync(work, { recursive: true });
  const manifest = readJson<{ tiles: RenderTile[] }>(join(DERIVED, name, "manifest.json"));
  await preparePaintInput(join(DERIVED, name), manifest.tiles, work, "draft");
  const documents: unknown[] = [], cached: string[] = [], missing: string[] = [];
  for (const file of ["osm.json", "ground.json", "roads.json"]) {
    const path = join(RAW, name, file);
    if (existsSync(path)) { documents.push(readJson(path)); cached.push(file); } else missing.push(file);
  }
  const evidence = { area: { title: area.title, country: REGIONS[area.region].country, bbox: area.bbox }, cached, missing, tags: summarizeTags(documents) };
  const schema = join(work, "schema.json"), result = join(work, "result.json");
  rmSync(result, { force: true });
  writeFileSync(schema, JSON.stringify({ type: "object", additionalProperties: false, required: ["instructions", "evidence", "uncertainties", "imagesReviewed", "suggestedCharacter", "geometryConstraints"], properties: {
    imagesReviewed: { type: "boolean" },
    instructions: { type: "string" }, evidence: { type: "array", items: { type: "string" } }, uncertainties: { type: "array", items: { type: "string" } },
    suggestedCharacter: { type: 'string' }, geometryConstraints: { type: 'array', items: { type: 'string' } },
  } }));
  const prompt = classificationPrompt(evidence);
  const log = await codex(work, prompt, { images: ["input.png", "height.png"], outputSchema: schema, output: result });
  if (!existsSync(result)) throw new Error(`Codex produced no classification.\n${log}`);
  const style = reviewedClassification(readJson(result));
  writeFileSync(`${output}.tmp`, JSON.stringify(style, null, 2));
  renameSync(`${output}.tmp`, output);
  console.log(output);
}

await main();

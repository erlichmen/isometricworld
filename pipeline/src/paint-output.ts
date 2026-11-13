import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

/** Only a successful final run selects art for export; drafts never change this pointer. */
export function selectedPaintDirectory(directory: string, manifest: { bbox: unknown; camera: unknown }) {
  const selection = join(directory, "paint-selection.json");
  if (!existsSync(selection)) return join(directory, "paint");
  const value: unknown = JSON.parse(readFileSync(selection, "utf8"));
  const selected = value as { styleHash?: string; bbox?: unknown; camera?: unknown } | null;
  if (!selected || typeof selected.styleHash !== "string" || !/^[a-f0-9]{64}$/.test(selected.styleHash)
    || !isDeepStrictEqual(selected.bbox, manifest.bbox) || !isDeepStrictEqual(selected.camera, manifest.camera))
    throw new Error("Selected painting has invalid style or render provenance; finish a matching final paint before exporting.");
  const paint = join(directory, "paint-styles", selected.styleHash, "paint");
  if (!existsSync(paint)) throw new Error("Selected final painting is missing; finish the paint before exporting.");
  return paint;
}

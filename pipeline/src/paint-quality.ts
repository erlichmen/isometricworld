import sharp from "sharp";
import { applyRegistration, type Registration } from "./register.ts";

/** Mean brightness of each cell of an 8×8 grid (catches black bands or patches a mean over the image hides). */
async function cells(file: string | Buffer) {
  const d = await sharp(file).toColourspace("srgb").removeAlpha().resize(8, 8, { fit: "fill" }).raw().toBuffer();
  return Array.from({ length: 64 }, (_, k) => (d[k * 3] + d[k * 3 + 1] + d[k * 3 + 2]) / 3);
}

/** Codex sometimes returns black bands or near-black images: any cell much darker than the render. */
export async function hasDarkPatch(out: string | Buffer, input: string | Buffer) {
  const [o, n] = [await cells(out), await cells(input)];
  // Near-black reference cells are empty padding, including resampling fringes.
  return o.some((v, k) => n[k] >= 10 && v < 40 && v < 0.5 * n[k]);
}

export class PaintQualityError extends Error {}

/** A failed last attempt must never become saved artwork. */
export async function writeCheckedPaint(input: string, painted: string, output: string, qa: Registration) {
  if (await hasDarkPatch(painted, input)) throw new PaintQualityError("Black band or patch in the paint");
  const structured = qa.texture >= 0.05;
  if (structured && qa.score < 0.45) throw new PaintQualityError(`Paint does not follow the render (match ${qa.score.toFixed(2)} < 0.45)`);
  const warp = structured && qa.score > qa.identity + 0.01;
  await applyRegistration(painted, output, warp ? qa : { ...qa, scale: 1, dx: 0, dy: 0 });
  return warp;
}

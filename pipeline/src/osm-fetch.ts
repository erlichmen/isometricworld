import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scheduler } from "node:timers/promises";
import { validateBbox } from "../../shared/src/validate.ts";

type Bbox = [number, number, number, number];
type OsmElement = { type: "node" | "way" | "relation"; id: number; [key: string]: unknown };
type OsmData = { elements: OsmElement[]; [key: string]: unknown };
const SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
const OVERPASS_CH = 'https://api.overpass.ch/v1/interpreter';
let overpassChQueue: Promise<unknown> = Promise.resolve();
let lastOverpassChStart = -Infinity;

function limitedOverpassCh(request: () => Promise<OsmData>) {
  const task = overpassChQueue.then(async () => {
    const delay = 2000 - (performance.now() - lastOverpassChStart);
    if (delay > 0) await scheduler.wait(Math.ceil(delay));
    lastOverpassChStart = performance.now();
    return request();
  });
  // shortcut: shared across downloads in this process; coordinate externally for multiple CLI processes.
  overpassChQueue = task.catch(() => {});
  return task;
}

export function checkedOsmData(value: unknown): OsmData {
  const data = value as OsmData | null;
  if (!data || typeof data !== "object" || data.remark || !Array.isArray(data.elements)
    || data.elements.some(e => !e || !["node", "way", "relation"].includes(e.type) || !Number.isSafeInteger(e.id) || e.id < 1)) {
    throw new Error(`Incomplete OSM response${data?.remark ? `: ${String(data.remark).slice(0, 200)}` : ""}`);
  }
  return data;
}

function saveJson(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { writeFileSync(temporary, JSON.stringify(value), { flag: "wx" }); renameSync(temporary, file); }
  finally { rmSync(temporary, { force: true }); }
}

async function readResponse(response: Response) {
  if (!response.body) throw new Error("Empty response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32 * 1024 * 1024) { await reader.cancel(); throw new Error("OSM response exceeds 32 MiB"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return checkedOsmData(JSON.parse(Buffer.concat(chunks).toString()));
}

/** Fetch sequential small patches, retaining complete geometry and resumable parts. */
export async function fetchOsm(bbox: Bbox, selectors: (box: string) => string, file: string, label: string, refresh = false): Promise<OsmData> {
  validateBbox(bbox);
  const [s, w, n, e] = bbox;
  const rows = Math.ceil((n - s) / 0.02), columns = Math.ceil((e - w) / 0.02);
  if (rows * columns > 256) throw new Error("OSM area is too large. Split it into smaller areas before fetching.");
  const apiKey = process.env.OVERPASS_CH_API_KEY?.trim();
  const servers = apiKey ? [OVERPASS_CH, ...SERVERS] : SERVERS;
  let preferred = 0;
  async function request(query: string) {
    const errors: string[] = [];
    for (let attempt = 0; attempt < servers.length * 2; attempt++) {
      if (attempt === servers.length) { console.warn("  overpass: retrying servers in 5 seconds…"); await scheduler.wait(5000); }
      const index = (preferred + attempt) % servers.length, endpoint = servers[index];
      try {
        const download = async () => {
          const response = await fetch(endpoint, {
            method: "POST", body: new URLSearchParams({ data: query }), redirect: "error", signal: AbortSignal.timeout(45_000),
            headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": "isometric-world/0.3 (+https://github.com/erlichmen/isometricworld; open-data map)",
              ...(endpoint === OVERPASS_CH && apiKey ? { 'X-API-Key': apiKey } : {}) },
          });
          if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
          return readResponse(response);
        };
        const data = await (endpoint === OVERPASS_CH ? limitedOverpassCh(download) : download());
        preferred = apiKey ? 0 : index;
        return data;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const message = `${new URL(endpoint).hostname}: ${apiKey ? detail.replaceAll(apiKey, '[redacted]') : detail}`;
        errors.push(message);
        console.warn(`  overpass ${message}${attempt + 1 < servers.length * 2 ? "; trying the next server" : ""}`);
      }
    }
    throw new Error(`OSM ${label} download failed (${errors.join("; ")}). Completed parts are cached; retry to resume.`);
  }

  const elements = new Map<string, OsmElement>();
  let first: OsmData | undefined;
  let part = 0;
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const bounds = [s + (n - s) * row / rows, w + (e - w) * column / columns, s + (n - s) * (row + 1) / rows, w + (e - w) * (column + 1) / columns];
    const box = `(${bounds.map(v => v.toFixed(10)).join(",")})`;
    const query = `[out:json][timeout:25][maxsize:67108864];\n(${selectors(box)});\nout body geom;`;
    const cached = join(dirname(file), "overpass", `${createHash("sha256").update(query).digest("hex")}.json`);
    let data: OsmData | undefined;
    if (!refresh && existsSync(cached)) {
      try { data = checkedOsmData(JSON.parse(readFileSync(cached, "utf8"))); }
      catch { /* Re-fetch an incomplete part; keep completed parts intact. */ }
    }
    const reused = !!data;
    if (!data) {
      console.log(`  ${label}: fetching OSM part ${part + 1}/${rows * columns} ${box}`);
      data = await request(query);
      saveJson(cached, data);
    }
    first ??= data;
    for (const element of data.elements) elements.set(`${element.type}/${element.id}`, element);
    console.log(`  ${label}: OSM part ${++part}/${rows * columns}${reused ? " (cached)" : ""}, ${elements.size} elements`);
  }
  const result = { ...first, elements: [...elements.values()] };
  saveJson(file, result);
  return result;
}

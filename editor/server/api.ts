import type { IncomingMessage, ServerResponse } from 'node:http';
import { EditorError, WorldStore } from './store.ts';
import { OsmService } from './osm.ts';
import { PlaceSearch } from './search.ts';
import { BUILD_ID, BuildManager } from './builds.ts';
import { PublicationManager } from './publications.ts';
import { streamBuilds } from './build-events.ts';
import { readCodexSeat, type CodexSeat } from './codex-seat.ts';

const LIMIT = 1024 * 1024;
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new EditorError('Content-Type must be application/json');
  if (Number(req.headers['content-length']) > LIMIT) { req.resume(); throw new EditorError('Request exceeds 1 MiB', 413); }
  const chunks = await new Promise<Buffer[]>((resolve, reject) => {
    let length = 0, exceeded = false;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (exceeded) return;
      if (length > LIMIT) { exceeded = true; reject(new EditorError('Request exceeds 1 MiB', 413)); return; }
      chunks.push(Buffer.from(chunk));
    });
    req.on('end', () => resolve(chunks));
    req.on('error', reject);
    req.on('aborted', () => reject(new EditorError('Request body was interrupted')));
  });
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new EditorError('Invalid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new EditorError('Expected a JSON object');
  return value as Record<string, unknown>;
}
function shape(value: Record<string, unknown>, fields: string[]) {
  if (Object.keys(value).length !== fields.length || !fields.every(f => Object.hasOwn(value, f))) throw new EditorError('Unexpected request fields');
}
export function createApi(options: { store?: WorldStore; osm?: OsmService; search?: PlaceSearch; builds?: BuildManager; publications?: PublicationManager; seatStatus?: () => Promise<CodexSeat> } = {}) {
  const store = options.store ?? new WorldStore(), osm = options.osm ?? new OsmService();
  const search = options.search ?? new PlaceSearch();
  const builds = options.builds ?? new BuildManager();
  let publications = options.publications;
  const publicationManager = () => publications ??= new PublicationManager(builds);
  let seat: Promise<CodexSeat> | undefined, seatCheckedAt = 0;
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = req.url?.split('?')[0];
    if (!path?.startsWith('/api/editor/')) { next(); return; }
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(value));
    };
    try {
      const port = req.socket.localPort;
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) throw new EditorError('Loopback connection required', 403);
      const allowed = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
      if (!port || !allowed.includes(req.headers.host ?? '')) throw new EditorError('Loopback Host required', 403);
      const origin = `http://${req.headers.host}`;
      if (req.headers.origin && req.headers.origin !== origin) throw new EditorError('Same-origin request required', 403);
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(String(req.headers['sec-fetch-site']))) throw new EditorError('Same-origin request required', 403);
      if (req.method !== 'GET' && req.headers.origin !== origin) throw new EditorError('Same-origin Origin required', 403);
      if (path === '/api/editor/codex-seat' && req.method === 'GET') {
        if (req.url!.includes('?')) throw new EditorError('Unexpected seat-status query fields');
        if (!seat || Date.now() - seatCheckedAt >= 60000) { seatCheckedAt = Date.now(); seat = (options.seatStatus ?? readCodexSeat)(); }
        send(200, await seat); return;
      }
      if (path === '/api/editor/publications' && req.method === 'GET') {
        const query = new URL(req.url!, origin).searchParams;
        if ([...query.keys()].some(key => key !== 'region') || query.getAll('region').length > 1) throw new EditorError('Unexpected publication query fields');
        send(200, await publicationManager().snapshot(query.get('region') ?? undefined)); return;
      }
      if (['/api/editor/publications/prepare', '/api/editor/publications/publish', '/api/editor/publications/preview'].includes(path) && req.method === 'POST') {
        if (req.url!.includes('?')) throw new EditorError('Unexpected publication query fields');
        const value = await body(req), action = path.split('/').at(-1)!;
        shape(value, action === 'preview' ? ['id'] : [action === 'prepare' ? 'region' : 'id', 'revision']);
        if (action === 'preview') { if (typeof value.id !== 'string') throw new EditorError('Invalid publication identifier'); send(200, await publicationManager().preview(value.id)); }
        else send(202, await publicationManager().start(action as 'prepare' | 'publish', action === 'prepare' ? value.region : value.id, value.revision));
        return;
      }
      if (path === '/api/editor/world' && req.method === 'GET') { send(200, await store.snapshot()); return; }
      if (path === '/api/editor/world' && req.method === 'PUT') {
        const value = await body(req); shape(value, ['world', 'revision']);
        send(200, await builds.withSaveLock(() => store.save(value.world, value.revision))); return;
      }
      if ((path === '/api/editor/builds' || path === '/api/editor/builds/events') && req.method === 'GET') {
        const query = new URL(req.url!, origin).searchParams;
        if ([...query.keys()].some(key => key !== 'area') || query.getAll('area').length > 1) throw new EditorError('Unexpected build query fields');
        const area = query.get('area') ?? undefined;
        if (path.endsWith('/events')) await streamBuilds(res, builds, area);
        else send(200, await builds.snapshot(area));
        return;
      }
      if (['/api/editor/builds', '/api/editor/builds/refresh', '/api/editor/builds/paint', '/api/editor/builds/draft', '/api/editor/builds/tiles', '/api/editor/builds/classify'].includes(path) && req.method === 'POST') {
        const value = await body(req); shape(value, ['area', 'revision', ...(path.endsWith('/tiles') ? ['tiles'] : [])]);
        const action = path.split('/').at(-1);
        send(202, await builds.start(value.area, value.revision, action === 'classify' ? 'classify' : action === 'builds' || action === 'refresh' ? undefined : 'paint', action === 'draft' || action === 'tiles' ? action : 'final', action === 'refresh', value.tiles)); return;
      }
      if (path === '/api/editor/paint-style' && req.method === 'PUT') {
        const value = await body(req); shape(value, ['area', 'revision', 'instructions', ...(Object.hasOwn(value, 'suggestedCharacter') ? ['suggestedCharacter'] : [])]);
        send(200, await builds.saveStyle(value.area, value.revision, value.instructions, value.suggestedCharacter)); return;
      }
      const preview = /^\/api\/editor\/builds\/([^/]+)\/preview\.webp$/.exec(path);
      const selection = /^\/api\/editor\/builds\/([^/]+)\/selection$/.exec(path);
      const details = /^\/api\/editor\/builds\/([^/]+)\/details$/.exec(path);
      if (details && req.method === 'GET') {
        const query = new URL(req.url!, origin).searchParams;
        if (!BUILD_ID.test(details[1]) || [...query.keys()].some(key => !['x', 'y', 'source'].includes(key)) || !['x', 'y', 'source'].every(key => query.getAll(key).length === 1)) throw new EditorError('Invalid preview details query');
        const x = query.get('x')!, y = query.get('y')!, source = query.get('source')!;
        if (![x, y].every(v => /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v) && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 1024 * 10000000) || !/^[a-f0-9]{64}$/.test(source)) throw new EditorError('Invalid preview details query');
        send(200, await builds.previewDetails(details[1], Number(x), Number(y), source)); return;
      }
      if (selection && req.method === 'GET') {
        if (!BUILD_ID.test(selection[1]) || req.url!.includes('?')) throw new EditorError('Invalid preview URL');
        send(200, await builds.selectionPreview(selection[1])); return;
      }
      if (preview && req.method === 'GET') {
        if (!BUILD_ID.test(preview[1]) || req.url!.includes('?')) throw new EditorError('Invalid preview URL');
        const image = await builds.preview(preview[1]);
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': image.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(image); return;
      }
      const dzi = /^\/api\/editor\/builds\/([^/]+)\/(?:preview|selection)(?:-v(\d+))?\.dzi$/.exec(path);
      const tile = /^\/api\/editor\/builds\/([^/]+)\/(?:preview|selection)(?:-v(\d+))?_files\/(\d+)\/(\d+)_(\d+)\.webp$/.exec(path);
      if ((dzi || tile) && req.method === 'GET') {
        const match = (dzi || tile)!;
        if (!BUILD_ID.test(match[1]) || req.url!.includes('?')) throw new EditorError('Invalid preview URL');
        const version = match[2] === undefined ? undefined : Number(match[2]);
        const selected = path.includes('/selection');
        const data = dzi ? await builds.previewDescriptor(match[1], version, selected) : await builds.previewTile(match[1], Number(tile![3]), Number(tile![4]), Number(tile![5]), version, selected);
        res.writeHead(200, { 'Content-Type': dzi ? 'application/xml; charset=utf-8' : 'image/webp', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(data); return;
      }
      if (path === '/api/editor/osm' && req.method === 'POST') {
        const value = await body(req); shape(value, ['area', 'revision']);
        send(200, await builds.loadOsm(value.area, value.revision, osm)); return;
      }
      if (path === '/api/editor/search' && req.method === 'POST') {
        const value = await body(req); shape(value, ['query']);
        send(200, await search.search(value.query)); return;
      }
      send(404, { error: 'Unknown editor API route or method' });
    } catch (error) {
      send(error instanceof EditorError ? error.status : error instanceof Error && /^(world|regions|cities|areas|defaultCity|bbox|revision)/.test(error.message) ? 400 : 500,
        { error: error instanceof EditorError || error instanceof Error && /^(world|regions|cities|areas|defaultCity|bbox|revision)/.test(error.message) ? error.message : 'Editor operation failed; configuration was not changed.' });
    }
  };
}

export const editorApi = createApi();

import { createServer, type Server } from 'node:http';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, join, sep } from 'node:path';

const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.avif': 'image/avif', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
export async function startPublicationPreview(site: string): Promise<{ server: Server; origin: string }> {
  const root = await realpath(site);
  const candidate = dirname(root);
  let release: string | undefined;
  try {
    const metadata = JSON.parse(await readFile(join(candidate, 'publication.json'), 'utf8'));
    if (metadata.format === 'r2-region-v1' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(metadata.id)) release = `/releases/${metadata.id}/`;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const server = createServer(async (req, res) => {
    try {
      const port = (server.address() as { port: number }).port;
      const origin = `http://127.0.0.1:${port}`;
      if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin && req.headers.origin !== origin || !['GET', 'HEAD'].includes(req.method ?? '') || req.headers['sec-fetch-site'] === 'cross-site') { res.writeHead(403); res.end(); return; }
      const pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
      if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').includes('..')) throw new Error('Invalid path');
      if (pathname === '/p/s.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end('/* Local preview: analytics disabled. */'); return; }
      let base = root, relative = pathname;
      if (release && pathname.startsWith(release)) {
        const asset = pathname.slice(release.length);
        if (asset.startsWith('site/')) relative = asset.slice(5);
        else if (asset.startsWith('regions/')) {
          base = join(candidate, 'regions');
          if ((await lstat(base)).isSymbolicLink() || await realpath(base) !== base) throw new Error('Outside preview');
          relative = asset.slice(8);
        }
        else throw new Error('Invalid release asset');
      } else if (release && pathname.startsWith('/releases/')) throw new Error('Unknown release');
      let path: string;
      try { path = await realpath(join(base, relative)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; path = await realpath(join(base, relative + '.html')); }
      if (path !== base && !path.startsWith(base + sep)) throw new Error('Outside preview');
      if ((await stat(path)).isDirectory()) path = await realpath(join(path, 'index.html'));
      if (!path.startsWith(base + sep)) throw new Error('Outside preview');
      const bytes = await readFile(path);
      res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch { res.writeHead(404); res.end('Preview asset not found'); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.unref();
  return { server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

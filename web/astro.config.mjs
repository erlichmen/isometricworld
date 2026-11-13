// @ts-check
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { loadPublication } from './src/server/publication.mjs';

// hosting settings (TILES_ORIGIN, SITE_DOMAIN) live in the repo-root .env, never in git
const ENV = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(ENV)) process.loadEnvFile(ENV);

/**
 * Map data is not in web/public. In dev, /regions/* is served from the export cache
 * (data/web/regions: what `npm run export` built and `npm run publish` has not uploaded yet), and
 * everything else is proxied from production (R2), same-origin, so any dev port works without CORS.
 * The built site loads R2 directly.
 */
const publication = loadPublication();
const origin = publication.directory ? publication.releaseBase : (process.env.TILES_ORIGIN ?? '').replace(/\/+$/, '');
const CACHE = fileURLToPath(new URL('../data/web/', import.meta.url));
const TYPES = { avif: 'image/avif', webp: 'image/webp', png: 'image/png', json: 'application/json' };

/** @returns {import('vite').Plugin} */
const regionsOverlay = () => ({
	name: 'regions-overlay',
	configureServer(server) {
		server.middlewares.use(`${publication.releaseBase}/regions/`, (req, res) => {
			const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
			const file = (publication.directory ? publication.directory + '/' : CACHE) + 'regions' + path;
			if (!path.includes('..') && existsSync(file) && statSync(file).isFile()) {
				res.setHeader('Content-Type', TYPES[/** @type {'avif'|'webp'|'json'} */ (file.split('.').pop())] ?? 'application/octet-stream');
				res.setHeader('Cache-Control', 'no-store');
				res.setHeader('X-Source', 'local-cache');
				createReadStream(file).pipe(res);
				return;
			}
			if (!origin) { res.statusCode = 404; res.end('No published map assets'); return; }
			fetch(`${origin}/regions${req.url}`).then(async (r) => {
				res.statusCode = r.status;
				for (const h of ['content-type', 'cache-control', 'etag']) { const v = r.headers.get(h); if (v) res.setHeader(h, v); }
				res.setHeader('X-Source', 'r2');
				res.end(Buffer.from(await r.arrayBuffer()));
			}).catch((e) => { res.statusCode = 502; res.end(String(e)); });
		});
	},
});

/**
 * Real 301s for capitalised city links (/Tel-Aviv-Yafo → /tel-aviv-yafo): writes dist/_redirects,
 * which Cloudflare static assets apply before anything else. Matching is case-sensitive, so each city
 * gets its Title-Case and title-based spellings; anything else still falls back to 404.html's script.
 * (Not Astro's `redirects`: /Tel-Aviv-Yafo.html and /tel-aviv-yafo.html collide on macOS.)
 */
/** @returns {import('astro').AstroIntegration} */
const cityRedirects = () => ({
	name: 'city-redirects',
	hooks: {
		'astro:build:done': ({ dir }) => {
			const lines = [];
			for (const city of publication.views) {
				const slug = city.slug;
				const titleCase = slug.replace(/(^|-)([a-z])/g, (_, s, c) => s + c.toUpperCase());
				const fromTitle = city.title.trim().replace(/\s+/g, '-');
				for (const from of new Set([titleCase, fromTitle, slug.toUpperCase()])) {
					if (from !== slug && /^[\w-]+$/.test(from)) lines.push(`/${from} /${slug} 301`);
				}
			}
			writeFileSync(new URL('_redirects', dir), lines.join('\n') + '\n');
		},
	},
});

// https://astro.build/config
export default defineConfig({
	integrations: [cityRedirects()],
	build: publication.releaseBase ? { assetsPrefix: `${publication.releaseBase}/site` } : {},
	site: process.env.SITE_DOMAIN ? `https://${process.env.SITE_DOMAIN}` : undefined,
	vite: {
		// the browser has no process.env: bake the tile origin into the viewer
		define: { __TILES_ORIGIN__: JSON.stringify(origin), 'import.meta.env.PUBLICATION_PROJECT_ROOT': JSON.stringify(fileURLToPath(new URL('../', import.meta.url))) },
		// pre-bundle the viewer so the dev server never serves a stale dependency
		optimizeDeps: { include: ['openseadragon'] },
		plugins: [regionsOverlay()],
	},
});

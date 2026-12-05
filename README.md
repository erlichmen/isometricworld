# Isometric World

Isometric maps of real cities, built from open data. Everything is TypeScript.

![Tel Aviv-Yafo](video/tel-aviv-yafo.gif)

First city: **Tel Aviv-Yafo** (`/tel-aviv-yafo` on the dev server), from Jaffa to Yarkon Park and
Ramat Gan, including the sea. Full-quality clip: [`video/tel-aviv-yafo.mp4`](video/tel-aviv-yafo.mp4).

## The idea

Real cities as a hand-painted isometric illustration you can pan and zoom like a map, with every building,
street and tree where it really is, and a little life on top (cars, buses, cats, parakeets, an airliner).

1. **Geometry from open data**: buildings and trees (municipal GIS, OpenStreetMap), streets, parks,
   coastline (OpenStreetMap), terrain (Copernicus DEM). No Google or other proprietary map content.
2. **One orthographic camera per region** (45° tilt, 0.25 m/px) renders it as a plain 3D model with three.js.
3. **An image model repaints every window** of that render in one illustrated style, checked against the
   render so nothing moves.
4. **A deep-zoom web viewer** (Astro + OpenSeadragon) streams the painted tiles from Cloudflare R2 and draws
   the simulated traffic on top.

## Quick start

Needs Node 24+. Raw rendering uses Skia Canvas and native WebGL; Chrome/Chromium is optional for the browser renderer, browser tests and film capture (`CHROME_PATH`). Optional steps use FFmpeg (clips), gifsicle (GIF), the Codex CLI
(painting) and a Cloudflare account with wrangler (publishing).

```sh
npm install
npm run editor     # local region editor at http://127.0.0.1:4322
# Viewer development (release previews are available in the editor):
npm run dev        # legacy viewer development; use the editor for release previews
```

Building the map yourself starts at **Pipeline** below. Prepare and preview a publication from the editor;
only deployment needs your Cloudflare login (`.env.example`). A prepared candidate can also be opened
with `STATIC_PUBLICATION_DIR=/absolute/path/to/candidate npm run dev` before deployment.

**Adding a city** (for people and coding agents): see [AGENTS.md](AGENTS.md): what to research, which open
datasets and licences are acceptable, code changes, pipeline commands and checks. Sources and credit lines:
[ATTRIBUTION.md](ATTRIBUTION.md).

## Regions and cities

This is an npm-workspaces monorepo: `web/` is the public viewer, `pipeline/` builds the map,
`editor/` is the local geographic editor, and `shared/` holds place types and configuration.

Run `npm run editor` and open http://127.0.0.1:4322 to inspect OSM features, create regions, draw areas,
configure city views and build raw isometric previews. Select a saved area and use **Build isometric preview**;
stage progress, logs and a zoomable result appear in the editor. Painting automatically classifies the area's local architecture and vegetation; review its instructions and choose a quick whole-area draft, selected tile previews or the final tiled painting (Codex CLI and ChatGPT login required). Select just one tile to test local detail. Counts, logs and previews update live. Changes stay in a draft until saved; existing map cameras are protected.
Ready painted tiles appear over a compatible whole-area draft, with raw imagery filling any gaps; select individual tiles in the preview to paint them in detail. Prepare a region publication, preview the public viewer, then explicitly publish it to Cloudflare. See [editor/README.md](editor/README.md) for editing, checks and limitations.

`shared/src/world.json` is the one table of places, shared by the pipeline, editor and site.
`pipeline/src/places.ts` and `pipeline/src/areas.ts` retain their existing exports for callers.

- A **region** is one flat map: one orthographic camera in a local East-North-Up frame at the region's
  origin, one tile pyramid under `regions/<region>/` on R2 (see Hosting). A flat map stays accurate (~1° of building lean
  at 100 km) for every city within ~150 km of its origin, so they share it and you scroll between them.
  Far-apart cities get their own region (a world overview linking regions can come later).
- A **city** is a named view into a region. `/<city>` (e.g. `/tel-aviv-yafo`) opens the region centred on it;
  `/` opens the default city. Links with capitals (`/Tel-Aviv-Yafo`) redirect to the lowercase one (404 page).
- An **area** (`pipeline/src/areas.ts`) is a bbox the pipeline renders and paints; it belongs to a region,
  and every step switches to that region's camera (`openArea` → `useRegion`).

Links: `/tel-aviv-yafo?at=32.054,34.752,1` (lat, lon, screen width in km), `#@x,y,zoom` (kept in the URL
while you pan), `#metro` (whole region).

## Hosting

Cloudflare infrastructure and the $1/$5 account-wide budget alerts are configured in
[`infra/`](infra/README.md). Terraform manages the existing bucket and Worker identity; Wrangler
deploys application code, and the publisher uploads regions. Budget alerts do not stop R2 charges.

**One Cloudflare Worker, independently published R2 regions.** Region paths such as
`/israel-center` and city aliases such as `/tel-aviv-yafo` resolve to that region's current release.
Publishing a brand-new region makes its URL available without redeploying the shared Worker.

In the editor, save changes, **Prepare publication**, open **Preview publication**, then explicitly
**Publish**. Preparation uses compatible detailed paintings, then a whole-area draft, then raw renders
in remaining gaps. It lists unbuilt areas as excluded and rejects invalid existing builds. It does
not start image generation. The preview includes the actual public viewer, credits and traffic.

```sh
npm run publish -- israel-center --prepare-only  # prepare and validate locally; no upload
npm run publish -- israel-center                 # prepare, then ask to upload this region to R2
npm run deploy                                  # one-time shared Worker rollout, or Worker code updates
```

Set `CLOUDFLARE_ACCOUNT_ID` and authenticate with `npx wrangler login` or a
`CLOUDFLARE_API_TOKEN` with R2 object read/write permissions (plus Workers deployment permissions when
deploying). The bucket `isometricworldtiles` is bound privately as `TILES` in `wrangler.jsonc`.
`SITE_DOMAIN` optionally selects a custom site domain. Set `SITE_ORIGIN` to the existing public
Worker URL when using an R2-only token; otherwise the publisher discovers the Workers subdomain using
the account API, which also requires permission to read it. Local preparation and preview need no credentials.
The new publication flow does not need a public bucket, a tile domain, or `TILES_ORIGIN`.

Each release is self-contained: `releases/<publication-id>/site/` holds its viewer pages and code;
`releases/<publication-id>/regions/<region>/` holds mixed lossless PNG tiles, data and opening previews. A
publish uploads only this region's release, then activates its
`regions/<region>/current.json` pointer last. Other regions and their URLs keep their current release.
Failure before activation leaves the active region intact and retains the local candidate for retry.
If the activation request loses its response, the result may be uncertain; check the live region
before retrying rather than assuming the old release is still active. City
aliases are checked for ownership; stale removed aliases do not expose old pages. The homepage keeps
its initially published region and follows that region's current home view.

The map's files are stored in R2, so the Workers static-assets 20,000-file and 25 MiB limits do not
constrain a region publication. Only the mixed map layer is exported; the separate raw toggle and
legacy WebP pyramid are omitted. Release URLs are immutable; top-level pages resolve the active
pointer. The Worker serves R2 assets through the site's own origin.

**Back up `data/publications/` with your source artwork.** It contains immutable local candidates and
per-region successful-publication records. Previous static archives and `data/web-state/` are retained;
they are not automatically migrated. Do not run publishers concurrently from different machines:
the existing build/publication lock coordinates only this local checkout. Releases accumulate locally
and in R2; this flow does not delete old releases automatically.

Install Oxipng (`brew install oxipng`) before preparing a publication. New releases encode PNG tiles and previews, then run Oxipng `-o 4` in place before hashing and uploading. Preparation logs bytes saved. Source paintings and renders stay untouched; no extra pixel-comparison pass runs. Lossless PNG releases can be larger than the older lossy AVIF releases. Set `OXIPNG_PATH` only if the executable is outside your PATH.

Deploy the updated shared Worker once before publishing PNG releases; older AVIF releases remain supported. The first rollout needs the shared Worker deployed with its R2 binding. Region publishing after that
needs no viewer deployment. Preparing or publishing a region never deploys the shared Worker.
Cloudflare billing and quotas for R2 operations, storage and Worker requests still apply; there is no
site-wide static map bundle.

**Analytics:** Pirsch (cookie-free), proxied first-party by `worker/index.ts` under `/p/*`. Set its
access key once with `npx wrangler secret put PIRSCH_ACCESS_KEY`. Local candidate previews disable
analytics. The editor/API remain local and are never deployed.

### Legacy export cache

The older `npm run export -- <areas>` path writes changed tiles to `data/web/regions/<region>/`, with
published hashes in `data/web-state/<region>.json`. Its explicit `--legacy-r2` uploader and
`TILES_ORIGIN` are retained for existing public-bucket exports. They are separate from editor region
releases. Do not delete `data/web-state/`; legacy development can overlay the unpublished cache over
its configured public R2 origin. The new Prepare/Preview/Publish path uses its own immutable snapshots
and never empties or replaces this legacy state.

## Pipeline

If public Overpass downloads keep failing, get a key from [overpass.ch](https://overpass.ch/) and set
`OVERPASS_CH_API_KEY` in the root `.env`. Pipeline `fetch` tries it first for each uncached query, then
falls back to the existing public servers on errors, including invalid keys or exhausted quota. With no
key, the public-server order is unchanged. Requests to overpass.ch are serialized and spaced at least
two seconds apart (at most 30 per minute), including failed attempts and retries, across all downloads
in a pipeline process. Separate CLI processes or other apps using the same account do not share this
limiter. Queries remain cached across providers, so retrying resumes
completed work. The key stays server-side in an `X-API-Key` header. The free plan currently provides
10,000 queries per month **for non-commercial use**; commercial use requires an appropriate paid plan.
See the [provider documentation](https://overpass.ch/docs) for current limits.

```sh
npm install

npm run fetch -- tlv-core              # municipal + OSM buildings, canopy, OSM ground, Copernicus DEM
npm run ground -- tlv-core             # terrain grid + OSM ground features (ENU)
npm run scene -- tlv-core              # 3D buildings + trees (ENU) binned by render tile
npm run render -- tlv-core             # open-data scene -> persistent Skia workers -> tiles
npm run render -- tlv-core --detail   # also retain 10 cm/pixel raw tiles; painter inputs stay 25 cm/pixel
npm run paint -- tlv-core --near 32.064,34.775 --radius 2   # Codex repaint (optional, slow)
npm run export -- rothschild tlv-core  # changed web tiles + data into the local cache (all areas of one region)
npm run dev                            # preview: local cache over production tiles
npm run publish -- israel-center --prepare-only  # prepare one mixed-map R2 region release locally
npm run dev                            # Astro + OpenSeadragon viewer
pipeline/watch-export.sh &             # re-export every 20 min while painting (preview in dev; publish when happy)

# tests and clips (against a running site; the URL argument can be left out when SITE_URL is set in .env)
npm -w pipeline exec tsx src/uitest.ts http://localhost:<port>/   # wheel/drag/keys, errors, screenshots
npm -w pipeline exec tsx src/perf.ts   http://localhost:<port>/   # bytes & time per zoom step
npm -w pipeline exec tsx src/tour.ts   http://localhost:<port>/ tour   # screenshots of known places
npm -w pipeline exec tsx src/traffictest.ts http://localhost:<port>/ 5     # 5 sim-minutes: overlaps, speeds, jams
npm -w pipeline exec tsx src/film.ts http://localhost:<port>/ ../video/tel-aviv-yafo.mp4  # 14 s 1080² 60 fps clip for X (--preview: quick 6 fps check; --blur 8: motion blur)
```

Raw renders default to `--backend skia`, with up to eight persistent worker processes (reduced on smaller CPU/RAM configurations). On the tested 64 GiB M1 Max this uses eight workers and four libvips PNG threads per worker; Skia and libuv pools default to one thread each. Core placement stays with the operating system. Override with `-j 6 --cpu-threads 2`, or set `RENDER_WORKERS` and `RENDER_CPU_THREADS` in the root `.env`. Standard `SKIA_CANVAS_THREADS` / `UV_THREADPOOL_SIZE` overrides are also respected. The editor captures the same settings when a raw job starts. Runtime initialization happens once per worker, then it processes many tiles. Existing render caches are retained; use the existing `--force` option when you intend to replace raw renders.

Saved **Local painting style** instructions now also drive procedural 3D buildings. The first raw build after an instruction edit uses the existing Codex CLI/ChatGPT login to translate the guidance into validated building variants; unchanged instructions reuse a cached recipe. This is text-only, with no image generation or per-tile LLM call. Supported details are wall/roof colours and materials, façade families, and flat/gabled roofs. The residential house façade uses two storeys of widely spaced windows (one on very short buildings) and one larger ground-level door on a visible wall; entrance placement is approximate. Footprints and input height limits stay fixed; mapped OSM appearance tags take precedence over regional defaults. Unsupported requests (including vegetation changes) are listed in the build log. Save edits before building. CLI renders load the same saved area guidance, or accept `--style-file <path>` containing a saved `PaintStyle` object. Changing the compiled style invalidates raw tile reuse and requires a whole-area render; `--only` cannot mix styles. Existing paintings remain on disk.

The native backend pins `gl@9.0.0-rc.10` for WebGL2 and `skia-canvas@4.0.1`. If native GPU initialization fails, the build fails without writing a new manifest; retry with `--backend chrome -j 4` (or `RENDER_BACKEND=chrome` in the editor). Install the native packages through `npm install`; the render path does not download data or start Chrome when Skia is selected.

| Step | File | What it does |
|---|---|---|
| camera | `pipeline/src/camera.ts` | One orthographic camera per region, tilted 45° down, 0.25 m/px, in a local ENU frame at the region origin (Israel Center: Dizengoff Square, heading 340°). The same math drives both the renderer and the border projection, so they align exactly. |
| fetch / scene | `pipeline/src/fetch.ts`, `scene.ts` | Buildings come from Tel Aviv-Yafo GIS (footprints + 2019 surveyed heights) and OSM elsewhere, and trees from the 2024 canopy layer, all extruded in our renderer. |
| ground | `pipeline/src/ground.ts`, `pipeline/page/ground.ts` | Terrain from Copernicus GLO-30 (a surface model: buildings removed with a morphological opening + blur), sea from the OSM coastline. The surface is drawn per tile from OSM onto a canvas texture draped on the terrain: landuse, parks, beach, water, pavements, roads at real widths (`roadspec.ts`, shared with traffic) with lane markings kept out of junctions, flat road ends with junction disks (no bulges at bridge ends), rail drawn in its layer (under road bridges), zebra crossings, paths, rail, soft contact shadows. Bridges/decks the municipal layer records as buildings (anything a motorway or railway runs through) are dropped in `scene.ts`. |
| render | `pipeline/src/render.ts`, `pipeline/page/renderer.ts` | Skia Canvas + native WebGL2 + three.js in persistent Node workers; `--backend chrome` retains Playwright. Buildings sit on the terrain grid and get window-grid facades; tree crowns are instanced. Each tile gets colour, height and exact lettering passes. Saved area instructions compile once through Codex into cached building variants; tile rendering itself is local. No API keys. |
| paint | `pipeline/src/paint.ts` | Codex CLI image generation (ChatGPT login, no API key). Each window gets four images: the render, the height map, the style reference (`pipeline/style/reference.png`) and the tree species sheet (`pipeline/style/trees.png`: ficus, tipuana, jacaranda, flame tree, olive, Aleppo pine, eucalyptus, date and fan palms; the render colour-codes each crown's species, mostly one species per ~40 m patch). Windows are 1024 px with stride 896, painted in rings from the centre; each continues its painted neighbours. Open sea reuses one validated sea texture. Any window with a black band or patch is repainted, and every restart re-checks finished windows. Negative window numbers need `--window=-7,4`. To fix something on a seam, delete the neighbour sharing it first (each window copies its painted neighbours' edge strips, so a repaint would copy the old mistake back). When tiles are assembled, deep water in every window is shifted to the median deep-sea colour, fading in from the coast, so the sea has no window-sized patches. `--older=<ISO time>` repaints windows painted before that time (after a style change) alongside a normal run. `--assemble` only rebuilds the art tiles. |
| export | `pipeline/src/export.ts` | Builds the `map` layer (paints, renders where unpainted) and the `photo` layer (renders) as an AVIF pyramid, only the tiles whose source changed since the published state, into the local cache. Every tile's content hash goes into `tiles-<layer>.<hash>.json` (the viewer requests `?v=<hash>`). Each city's opening view is saved as a small preview image (`preview/`), shown until the tiles are in. Roads go out columnar and delta-coded. OSM borders are projected onto the real terrain height from the height pass. OSM road bridges (layer > 0) are drawn over the painted tiles in the painted road style, so a bridge deck always lies on top of any rails or lanes Codex drew across it. |
| publish | `pipeline/src/publication.ts` | Prepares one mixed-map region release, uploads its viewer and map files to R2, then switches only that region’s activation pointer after successful uploads. |
| web | `web/src/scripts/map.ts`, `traffic.ts`, `cats.ts`, `sky.ts` | OpenSeadragon deep zoom: a sparse pyramid with a tile index (no 404s), level blending, and zoom limited to the metro. A canvas overlay draws borders, labels, and simulated cars and buses on OSM roads (split at every shared node): lanes within the drawn asphalt, car following with safe gaps, junctions taken in turns by approach, drifting cruise speeds; hidden behind buildings using the height pass and under bridges (higher OSM layer). A few street cats (~1 per 900 m of street) sit and stroll on the pavements when zoomed in close; small flocks of green parakeets dart over the streets, and every ~2 min an airliner comes in from the sea on the Ben Gurion approach and fades out inland. Keys: **B** borders · **T** traffic · **P** raw render · **I** about · **V** video mode (`?video`). `/#metro` shows the whole metro. |

Surface parking polygons get schematic bay markings and driving aisles clipped to their boundaries. These indicate parking to the painter, rather than surveyed stall positions; explicitly unpaved lots are left unmarked and underground or multi-storey parking is excluded from the ground surface.

Mapped playground polygons contain simple 3D slides, swings and climbing frames in both colour and height renders, so the painter can recognise and repaint the equipment. Placement is schematic: up to three pieces fit inside each boundary with clearance from edges and holes; polygons too narrow to fit equipment are left as play surfaces. Individual equipment locations and types are not surveyed.

Mapped bus stops have simple 3D signs; explicitly mapped shelters also get a roof and bench. Stops without a usable passenger location beside a road are skipped, including road-centre vehicle stop positions. The street furniture is schematic rather than surveyed.

Named OSM shops, cafés, services, offices and commercial/industrial buildings get schematic storefront signs where a building and street-facing façade can be matched unambiguously. Original-script names are drawn as shaped text and baked into both raw and painted imagery, with building/tree occlusion. Signs prefer camera-visible façades and use free wall slots when several tenants share a building. Exact signboards are restored after painting and window blending, so image generation does not have to spell the names. Unnamed, inactive, upper-floor, unmatched or excessively long names, and signs without free wall space, are omitted; dimensions and sign positions are illustrative. Lettering is naturally small at overview zoom levels.

The new POIs are fetched separately into `data/raw/<area>/items.json`; older areas still work without this file. Cached named commercial-building tags from `osm.json` also contribute signs. To add new POIs to an existing area, run `fetch`, `ground`, `scene`, then `render -- <area> --force` (and `--detail` if wanted). Render also writes transparent `signs/` tiles, plus `signs-detail/` with `--detail`. Draft and selected-tile previews restore the same signs. Repaint a small test patch to review the new street furniture before painting more. `paint -- <area> --assemble` can restore signs onto existing paintings, but existing paintings need repainting to acquire bus-stop geometry. Export locally for review; publishing and deployment remain separate actions.

**Add an area:** draw it in the editor, or add its bbox and region to `areas` in `shared/src/world.json`, then run fetch, ground, scene, render, paint and export.
Areas of one region share its camera and grid, so they line up.

An area's saved bbox is its requested coverage. The editor shows a faint dashed **generation ghost** around it: the projected rectangle is expanded for the map's soft edge and rounded outward to full render tiles. Fetch, ground, scene, render and painting include those surroundings, so the angle and edge fade do not cut into the selected area. Source downloads also allow for buildings up to 600 m tall. Existing areas gain the extra coverage on their next full fetch → ground → scene → render build; old paintings are preserved. This increases the number of tiles to render and paint, especially for small selections.

**Add a city:** create a city view in the editor, or add it to `cities` in `shared/src/world.json` (centre + width), and render its areas.
Far away: create a region (origin, heading, municipalities, credits), run `npm -w pipeline run boundaries -- <region>`, then areas and cities as above.
Tel Aviv-specific sources (municipal buildings and canopy in `fetch.ts`/`scene.ts`) need an OSM fallback elsewhere.

## Licence

Code: [MIT](LICENSE). Map imagery and videos: CC BY 4.0 together with the data credits
(© OpenStreetMap contributors, Tel Aviv-Yafo Municipality, Copernicus DEM, "Painted with AI").
Sources, licences and the required credit line are in [ATTRIBUTION.md](ATTRIBUTION.md).

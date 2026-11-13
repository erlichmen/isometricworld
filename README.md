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

Needs Node 24+, Chromium (or Chrome: set `CHROME_PATH`), and for the optional steps FFmpeg (clips), gifsicle (GIF), the Codex CLI
(painting) and a Cloudflare account with wrangler (publishing).

```sh
npm install
npm run editor     # local region editor at http://127.0.0.1:4322
# After a static publication exists locally:
npm run dev        # view the last successfully published static archive (port printed by Astro)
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

**Default: one Cloudflare Worker with static pages and map tiles.** Each region has its own path,
such as `/israel-center`; named city paths such as `/tel-aviv-yafo` still work. No R2 bucket is needed.

In the local editor, save your changes and use **Prepare publication** for a region. Preparation takes
its compatible painted tiles, then a whole-area draft, then raw renders in remaining gaps. Unbuilt
areas are listed as excluded; invalid existing builds must be fixed before publishing. It does not
start painting. Open the prepared public viewer locally, then explicitly click **Publish** to deploy.

The CLI uses the same flow:

```sh
npm run publish -- israel-center --prepare-only  # prepare and validate; no upload
npm run deploy -- <publication-id>              # deploy that prepared publication; asks first
# Or prepare and ask to deploy in one command:
npm run publish -- israel-center
```

Authenticate using `npx wrangler login` or a Workers deployment API token. `CLOUDFLARE_ACCOUNT_ID`
selects your account. `SITE_DOMAIN` is optional; without it, use the Worker's `workers.dev` address.
Preparation and local previews need neither credentials nor `TILES_ORIGIN`.

Publications stay under `data/publications/`: immutable candidate releases and a pointer to the last
successful deployment. **Back up this directory along with your source artwork.** Publishing a region
retains the last published versions of other regions in the deployment manifest; unchanged files are
reused by Cloudflare. Other regions are not regenerated. Failed preparations/deployments retain prior
successful state and source files. Existing R2 publications are not automatically imported.

Static publications include only the mixed map layer, with AVIF tiles across all zoom levels. The
separate raw-view toggle and legacy WebP pyramid are omitted. Preparation checks the entire site's
20,000-file allowance and 25 MiB per-file limit before deployment. All regions share this allowance.

**Analytics:** Pirsch (cookie-free), proxied first-party by the site's Worker (`worker/index.ts`, only
`/p/*`; snippet in `web/src/components/MapPage.astro`, production builds only). Set the access key once
(Pirsch → Settings → Integration → Add Client, type "Access Key"): `npx wrangler secret put PIRSCH_ACCESS_KEY`.

### Legacy map data (R2)

The original R2 workflow remains available explicitly through `npm run publish -- <region> --legacy-r2`.
After an R2 publish, rebuild and deploy the legacy viewer with `npm run build` and
`npm -w pipeline exec tsx src/deploy.ts`; these commands require the R2 settings below. The normal
`npm run deploy -- <publication-id>` command deploys a prepared static publication instead.

Map data is not in git or `web/public`. It lives in the R2 bucket `isometricworldtiles` (Cloudflare account
`CLOUDFLARE_ACCOUNT_ID`), served under `regions/<region>/` from its public origin `TILES_ORIGIN` (`.env`,
see `.env.example`; read by `pipeline/src/hosting.ts`).

```
data/derived/<area>/{render,paint,height}   sources (local only; expensive: back them up)
        │ npm run export -- <areas>          only tiles whose source changed (state: data/web-state/<region>.json)
        ▼
data/web/regions/<region>/                  local cache = unpublished changes
        │ npm run dev                        dev server serves the cache, redirects everything else to R2
        │ npm run publish -- <region> --legacy-r2  upload (asks [y/N]), check, record state, empty the cache
        ▼
R2 isometricworldtiles/regions/<region>/    production (dev and deployed builds read it)
        │ legacy viewer build + deploy       pages pick up the new file names and previews
```

- **Redeploy the legacy viewer after every R2 publish.** Each page is built with the published `world.json`: it preloads the
  content-hashed files named there and shows the city preview from it. Without a redeploy the site still
  works (the viewer reads the live `world.json`), but the preloads miss and the preview shows the old view.

- Everything but `data/world.json` is cached for a year (`immutable`): tile URLs carry `?v=<content hash>`
  from `tiles-<layer>.<hash>.json`, and the data files and city previews have their hash in the name, so a
  re-painted tile or a new export gets new URLs. `world.json` (60 s) names the current files; the page
  preloads the ones its build saw. Tiles are AVIF; the last WebP pyramid (`tiles.json`, `.webp`) stays as
  the fallback for browsers without AVIF.
- Export works without the cache: lower zoom levels that need an unchanged neighbour fetch it from R2.
  Exports stack until you publish (`data/web/<region>.state.json`); deleting `data/web/` drops unpublished
  work and nothing else. Keep `data/web-state/<region>.json`: it records the published state.
- Publish uses the wrangler login (`npx wrangler login`) or `CLOUDFLARE_API_TOKEN`. The Cloudflare API allows
  ~4 uploads/s: a whole region (~9k files) takes ~40 min once; later publishes carry only changes.
  `--keep` leaves the cache in place, `--yes` skips the question.
- The bucket is public, read-only (CORS: any origin, GET/HEAD), so a production build works from any host or
  local port. In dev, `/regions/*` goes through the dev server: the local cache first, then proxied from R2.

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
npm run render -- tlv-core -j 2        # open-data scene -> one ortho camera -> tiles (~0.2 s/tile)
npm run render -- tlv-core --detail   # also retain 10 cm/pixel raw tiles; painter inputs stay 25 cm/pixel
npm run paint -- tlv-core --near 32.064,34.775 --radius 2   # Codex repaint (optional, slow)
npm run export -- rothschild tlv-core  # changed web tiles + data into the local cache (all areas of one region)
npm run dev                            # preview: local cache over production tiles
npm run publish -- israel-center --prepare-only  # prepare a static mixed-map publication locally
npm run dev                            # Astro + OpenSeadragon viewer
pipeline/watch-export.sh &             # re-export every 20 min while painting (preview in dev; publish when happy)

# tests and clips (against a running site; the URL argument can be left out when SITE_URL is set in .env)
npm -w pipeline exec tsx src/uitest.ts http://localhost:<port>/   # wheel/drag/keys, errors, screenshots
npm -w pipeline exec tsx src/perf.ts   http://localhost:<port>/   # bytes & time per zoom step
npm -w pipeline exec tsx src/tour.ts   http://localhost:<port>/ tour   # screenshots of known places
npm -w pipeline exec tsx src/traffictest.ts http://localhost:<port>/ 5     # 5 sim-minutes: overlaps, speeds, jams
npm -w pipeline exec tsx src/film.ts http://localhost:<port>/ ../video/tel-aviv-yafo.mp4  # 14 s 1080² 60 fps clip for X (--preview: quick 6 fps check; --blur 8: motion blur)
```

| Step | File | What it does |
|---|---|---|
| camera | `pipeline/src/camera.ts` | One orthographic camera per region, tilted 45° down, 0.25 m/px, in a local ENU frame at the region origin (Israel Center: Dizengoff Square, heading 340°). The same math drives both the renderer and the border projection, so they align exactly. |
| fetch / scene | `pipeline/src/fetch.ts`, `scene.ts` | Buildings come from Tel Aviv-Yafo GIS (footprints + 2019 surveyed heights) and OSM elsewhere, and trees from the 2024 canopy layer, all extruded in our renderer. |
| ground | `pipeline/src/ground.ts`, `pipeline/page/ground.ts` | Terrain from Copernicus GLO-30 (a surface model: buildings removed with a morphological opening + blur), sea from the OSM coastline. The surface is drawn per tile from OSM onto a canvas texture draped on the terrain: landuse, parks, beach, water, pavements, roads at real widths (`roadspec.ts`, shared with traffic) with lane markings kept out of junctions, flat road ends with junction disks (no bulges at bridge ends), rail drawn in its layer (under road bridges), zebra crossings, paths, rail, soft contact shadows. Bridges/decks the municipal layer records as buildings (anything a motorway or railway runs through) are dropped in `scene.ts`. |
| render | `pipeline/src/render.ts`, `pipeline/page/renderer.ts` | Headless Chrome (Playwright) + three.js. Buildings sit on the terrain grid and get window-grid facades; tree crowns are instanced. Each tile gets a color pass and a height pass. No network access, no API keys. |
| paint | `pipeline/src/paint.ts` | Codex CLI image generation (ChatGPT login, no API key). Each window gets four images: the render, the height map, the style reference (`pipeline/style/reference.png`) and the tree species sheet (`pipeline/style/trees.png`: ficus, tipuana, jacaranda, flame tree, olive, Aleppo pine, eucalyptus, date and fan palms; the render colour-codes each crown's species, mostly one species per ~40 m patch). Windows are 1024 px with stride 896, painted in rings from the centre; each continues its painted neighbours. Open sea reuses one validated sea texture. Any window with a black band or patch is repainted, and every restart re-checks finished windows. Negative window numbers need `--window=-7,4`. To fix something on a seam, delete the neighbour sharing it first (each window copies its painted neighbours' edge strips, so a repaint would copy the old mistake back). When tiles are assembled, deep water in every window is shifted to the median deep-sea colour, fading in from the coast, so the sea has no window-sized patches. `--older=<ISO time>` repaints windows painted before that time (after a style change) alongside a normal run. `--assemble` only rebuilds the art tiles. |
| export | `pipeline/src/export.ts` | Builds the `map` layer (paints, renders where unpainted) and the `photo` layer (renders) as an AVIF pyramid, only the tiles whose source changed since the published state, into the local cache. Every tile's content hash goes into `tiles-<layer>.<hash>.json` (the viewer requests `?v=<hash>`). Each city's opening view is saved as a small preview image (`preview/`), shown until the tiles are in. Roads go out columnar and delta-coded. OSM borders are projected onto the real terrain height from the height pass. OSM road bridges (layer > 0) are drawn over the painted tiles in the painted road style, so a bridge deck always lies on top of any rails or lanes Codex drew across it. |
| publish | `pipeline/src/publish.ts` | Uploads the cache to the R2 bucket (tiles and previews first, `world.json` last), checks every upload, records the published state, empties the cache. |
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

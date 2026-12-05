# Local region editor

From the repository root:

```sh
npm install
npm run editor
```

Open http://127.0.0.1:4322. The editor runs independently of the public viewer. Its API is available only through this loopback development server; the static build is a UI build check, not a hosted administration app.

Select a region, area or city in the left sidebar. Properties update an in-memory draft. Draw area creates a rectangle; selecting an existing area exposes corner handles for resizing. Place city sets a new city view's centre. Numeric forms provide the same controls without using the map. Save changes writes the shared configuration; Reload from disk asks before discarding unsaved work. New regions need a country before saving. Existing identifiers and region ownership are fixed, and deletion is outside this version.

Selecting an item also centers the map: regions fit their areas and city views, areas fit their rectangle, and city views use their saved centre and view width. Re-selecting an item returns to it after panning elsewhere. This navigation does not change saved coordinates or camera settings.

Each area has a faint dashed **generation ghost**. The solid rectangle remains your requested coverage; the ghost automatically follows the region camera and covers the extra surroundings needed for the angled render, full edge tiles and the exported map's soft edge. Selecting an area fits both outlines. Resize the solid rectangle or edit an unlocked region camera to update the ghost; it is calculated, not a second editable area. New builds fetch, render and paint the extra coverage, increasing work for small areas. Existing areas need a full raw build to gain the ghost coverage; saved paintings and published tiles are retained.

The editor remembers the last selected region, area or city in browser local storage and restores it on refresh or a later visit, including its build/painting progress. Missing selections (such as an unsaved new item) fall back to the default region. This remembers selection only; unsaved configuration edits still need saving.

Use the place/address field above the map and press Search (or Enter). Choose a result to center the map and mark the location. Searching only changes the geographic view; it leaves the selected region and saved camera untouched. A new region, area or city can then be created at that location using the existing controls. Searches use Photon's OpenStreetMap geocoder through the local API, with no API key. Requests happen only on submission, are limited to one per second, and repeat results are cached in memory for 24 hours. Public-service failures and empty results are shown beside the search field.

Configuration lives in `shared/src/world.json`, consumed by both the editor and the existing pipeline/viewer entry points. Review its diff before rendering. Saves are validated and atomically replace this one document. A revision check rejects stale saves from another tab or a changed file. Existing source credit lines must be retained; add new credits without removing the required existing lines. New data sources still require the project attribution workflow in AGENTS.md and ATTRIBUTION.md.

Origins and headings are locked when generated or published artifacts exist. Israel Center is always locked. `TILES_ORIGIN` from the environment or root `.env` lets the server check production metadata; if that check cannot establish absence, it conservatively locks the camera. A new region's initial camera can be set before its first save.

The geographic workspace displays the standard OpenStreetMap background immediately, so you can locate streets and draw new areas before fetching detailed features. Background tiles load directly in the browser with visible OSM attribution and normal browser caching. They are not downloaded for offline use or fed to the painting pipeline. A visible message identifies background-tile failures.

Select a small saved area and press **Load area OSM**. This is the editor's only OSM download action: it loads buildings/trees, roads, ground features and mapped items into the same `data/raw/<area>/` datasets used by preview builds. Data has no time-based expiry. Pressing **Load area OSM** explicitly downloads fresh sources, bypassing the complete-file and patch caches. Preview builds reuse the saved data without downloading it again. Loading does not render, paint or publish. **Build isometric preview** reuses these sources and fetches municipal/terrain data separately when needed.

Toggle layers and click a feature for its original OSM tags, or use the keyboard-accessible feature selector. The inspector shows the shared generation coverage, including the surroundings needed by the renderer; only categories represented in the downloaded datasets appear. Missing heights are identified rather than invented. Inspection is limited to 0.05° per saved bbox dimension and a 20 MiB feature response. The pipeline's existing bounded, resumable Overpass queries and provider fallbacks are used; each request has a 45-second timeout. Source loading shares the global build/save/publication lock. A failed dataset download leaves its previous complete file intact; another explicit load requests fresh data again. Keep the local editor server running while downloads finish. Old `data/raw/editor/` caches are retained but no longer used.

```sh
npm run test:editor
npm run typecheck:editor
npm -w editor run build
# With the editor running and Chrome/Chromium installed:
npm -w editor run test:ui
```

Set `CHROME_PATH` for a nonstandard browser installation, `EDITOR_URL` for a different running editor URL, or `EDITOR_SCREENSHOT` for an optional smoke-test screenshot. Browser tests intercept configuration and OSM requests and save to a temporary directory; they do not alter real region definitions or rely on Overpass availability.

## Build an isometric preview

Select an area, save your changes, and click **Build isometric preview** in its properties panel. The editor runs the existing fetch → terrain → scene → render pipeline, then creates a zoomable raw preview. **View preview** opens the result, with pan/zoom controls and source credits.

New raw builds render 2560 × 2560 detail tiles at 10 cm/pixel, covering the same 256 m squares as before. The preview loads a Deep Zoom pyramid progressively and retains native detail as you zoom; its small WebP overview remains available for compatibility. Source tiles are snapshotted per build and 512-pixel preview tiles are composed and cached on demand. Standard 1024 × 1024 renders at 25 cm/pixel and 256 × 256 height passes remain the painter inputs, so the detail preview adds no AI work. Existing image-only previews still open normally. Higher pixel density does not add surveyed detail to schematic models or OSM geometry.

Pause the mouse over the isometric preview to inspect downloaded OSM building/street details. The
local server uses the saved camera and height pass to locate the visible surface, then matches OSM
building footprints or a nearby street. Names, mapped addresses, building types, levels and heights
appear only when present in the downloaded tags; nearby streets are labelled explicitly. No coordinates
are displayed and no external geocoding or OSM requests are made. Empty pixels, unmatched features and
older previews without matching source geometry have no tooltip. The tooltip hides while dragging or
zooming and does not intercept tile selection. This feature is local to the editor artwork preview.
Businesses from the downloaded POI file are listed separately when they map unambiguously inside the
hovered building. Tenant names do not replace the building's own name, and nearby shops are not assigned
to a building by proximity alone.

The CLI can also replace cached OSM sources: `npm run fetch -- <area> --refresh-osm`, followed by ground, scene and render (`--force` for existing render tiles). This is not a second editor button. Saved paintings and published state are retained; re-analyze local style and paint a new draft when you want paintings to reflect changed sources.

Once a preview exists, choose a **Painting mode** inside the preview:

- **Quick area draft** paints the whole area as one 1024-pixel overview. It tests overall local character quickly; it is not a detailed tile map or a guaranteed API low-quality setting.
- **Selected tiles** paints the tiles you choose at full resolution. Select just one tile to test local detail before a larger run.
- **Final** paints the overlapping windows and assembles the full-resolution tile map. A city can take hours and uses your image-generation allowance.

All modes use the existing Codex CLI and ChatGPT login, with no API key. Before painting, the editor automatically classifies local architecture and vegetation from cached OpenStreetMap tags and raw rendered geometry. **Local painting style** opens a dialog for analysis and editing. **Analyze area style** runs classification without painting; Close or Escape dismisses the dialog without discarding in-memory edits. It shows saved instructions, supporting evidence and unknowns; review or edit the instructions and use **Save painting instructions** before building or painting. Saved instructions also control 3D building colours/materials, façades and flat/gabled roofs. A raw build snapshots the saved guidance and compiles it through the existing text-only Codex CLI into a cached recipe; unchanged guidance reuses that recipe without another model call. Instruction edits trigger a full raw rerender. Footprints and height limits stay fixed, mapped OSM appearance takes precedence, and unsupported details are listed in the log. Vegetation guidance is not yet applied to the 3D scene. Placeholder render colours and city names are not evidence of real roof materials or tree species. Sparse data remains explicitly uncertain. The shared reference still controls the illustration style.

Classification must confirm it inspected both the render and height images; unavailable images fail the job instead of saving an incomplete profile. Image inputs use absolute paths and the Codex process runs in its image directory. Painting QA ignores near-black empty padding while still rejecting black patches inside visible map content.

New classifications separate **Observed facts**, **Suggested local character · unverified**, and **Geometry constraints**. Suggested character may use general architectural knowledge of the named place and country for plausible building character, roof forms, materials, colours and vegetation; it is not measured evidence. You can edit or clear those suggestions separately. Observations take priority; footprints, positions, relative building scale and heights, and streets remain fixed. City-specific guidance can replace generic render roof forms and facade patterns. Existing profiles are preserved; use **Analyze area style** again to regenerate guidance that still restricts roof changes. Editing suggestions creates a separate final painting namespace.

Completed/total window counts and logs update live. Open a final preview while painting to watch finished painted tiles replace the raw imagery, ring by ring, without resetting pan/zoom. A tile appears only once all its overlapping windows are ready; counts can advance before the image changes. Drafts show one-image progress; selected painting counts tiles. Credits and **Painted with AI** remain visible. Older Style test results remain readable, but new tests use one selected tile.

Painting continues across browser/server reloads and shares the same global build/configuration lock. **Resume painting** reuses saved windows and tiles for the same instructions after a failure or interruption; it does not refetch data or rerender geometry. Valid saved classifications are reused, including user edits. Changing area bounds/camera invalidates the profile. Logs show authentication failures, image checks, retries and pauses for Codex usage limits. The last available preview remains readable after a painting failure. Existing raw renders must match the area's saved bounds and camera before painting can start.

Draft and selected-preview files (including older Style test results) stay under `data/editor/jobs/<job-id>/art/`. Styled final windows, work files and tiles stay under `data/derived/<area>/paint-styles/<instructions-hash>/`; changing instructions starts a separate namespace, preserving prior paintings and their seam references. Only a successful final job updates `paint-selection.json`, which tells export which final style to use. Old areas without that selection continue exporting their legacy `paint/` directory. Nothing is published automatically.

On macOS, painting prefers the Codex CLI bundled with ChatGPT when installed, so an older `codex` on PATH does not reject the app's model settings. Otherwise it uses `codex` on PATH. Set `CODEX_PATH` in the environment before starting the editor to choose a specific executable. Model/login errors stop immediately and appear in the build log; other missing-image failures include the window's Codex log output.

Raw builds use persistent Skia/native WebGL workers and do not require Chrome. On the tested M1 Max, defaults are eight workers with four PNG threads each; CPU/RAM caps reduce worker count on smaller hosts. Set `RENDER_WORKERS` and `RENDER_CPU_THREADS` in the root `.env` to override; these settings are captured with the job. For the browser fallback, set `RENDER_BACKEND=chrome`; then the editor detects common Mac/Linux installations or uses `CHROME_PATH`. A failed native renderer stops the build and retains previous complete tiles/manifest; it does not silently change backend. No tile-hosting credentials are needed. Raw builds with saved area guidance need the existing Codex ChatGPT login to compile a new recipe; cached recipes and raw builds without guidance need no model call. Open-data downloads require internet access and can take time; upstream errors appear in the build log.

Pipeline OSM downloads use sequential patches up to 0.02° per side, bounded requests and public Overpass fallbacks (Private.coffee, then VK Maps) when the main server fails. Completed patches are kept in `data/raw/<area>/overpass/`, so **Retry build** resumes missing work. The complete `osm.json`, `roads.json` or `ground.json` is only replaced after every patch succeeds; incomplete server responses are rejected.

The stage list, expandable log and View preview button update live through server-sent events; no refresh is needed when a preview finishes. Jobs continue if you reload or close the browser, and their state is recovered from `data/editor/`. The stream reconnects automatically after network/server interruptions and restores the latest state. One build runs globally at a time because pipeline working files are shared. Configuration saves and geometry edits stay locked during the build, including during a disconnected stream. Failed/interrupted jobs offer **Retry build** when their processes have finished.

The local SSE API is `GET /api/editor/builds/events?area=<area-id>` (omit `area` for the global active build). It sends an immediate `build-state` event containing `{active, job, style}` (`style` is included for an area), then changed stage/status/log/profile snapshots as worker files change. Heartbeats run every 15 seconds and also reconcile stopped workers. Temporary read failures emit `build-error`; disconnecting releases the watcher and timers. Reconnecting starts with the current complete snapshot, so no event-history replay is required. The existing `GET /api/editor/builds` snapshot API remains available, but the browser no longer polls it.

Use areas no wider or taller than 0.25° per side; split larger regions into smaller patches. Start with a small test area. A build verifies saved inputs and existing cache provenance: if bounds or camera settings have changed since data was generated, use a new area identifier. Protected raw data, renders, paintings and published-state records are never deleted to make a build proceed. The renderer may log a failed tile while exiting normally; the editor checks every expected render and height tile before reporting success.

Building a raw preview rerenders its tiles after rebuilding ground and scene data, so geometry fixes (including closed road loops and roundabouts) appear without manually deleting cached renders. Saved paintings are retained; generate a fresh draft or paint a selected tile to review the corrected geometry.

Full-resolution output remains in `data/derived/<area>/`. The preview image (up to 4096 pixels on its longest side), job metadata and logs live in `data/editor/jobs/<job-id>/`. Building a preview leaves the public export cache unchanged. Exporting to the public viewer remains a separate pipeline operation.

Automated build tests use fixture pipeline scripts and temporary directories. Browser smoke tests mock build/status/image requests; they verify controls, reload/retry and preview display without launching a real city build or using the public tile service during automated navigation.

## Publish a region

Save configuration changes, then use the region's **Prepare publication** control. It includes areas
with compatible completed raw builds, combining detailed painted tiles, a compatible whole-area draft,
and raw renders in remaining gaps. Unbuilt areas are listed as excluded. Existing invalid builds must
be fixed before preparation can succeed. Publishing does not start image generation.

Preparation builds the actual public viewer locally and reports coverage, files and bytes. Open
**Preview publication** to inspect that immutable candidate, then explicitly press **Publish** to
upload this region to R2. Progress and logs survive reloads. Configuration saves and other pipeline
jobs use the same local lock while preparation or publishing runs. If configuration or source selection
changes after preparation, prepare again.

One shared Cloudflare Worker serves region paths such as `/israel-center` and city aliases such as
`/tel-aviv-yafo`. Each region has its own immutable release and activation pointer. Publishing even a
new region makes its URL usable without redeploying the viewer; other regions are not included in
its upload. Only the mixed lossless PNG map layer is exported, without the raw toggle or duplicate WebP pyramid. Install Oxipng (`brew install oxipng`); preparation optimizes staged PNGs in place with `-o 4` and logs bytes saved.
Static asset-count/per-file limits no longer apply to map publications.

Deploy the shared Worker once with its private `TILES` binding to R2 bucket `isometricworldtiles`.
Use `CLOUDFLARE_ACCOUNT_ID` and Wrangler login or an R2-capable Cloudflare API token. `SITE_DOMAIN` is
optional; `SITE_ORIGIN` can specify the existing workers.dev URL for R2-only tokens. Otherwise the
publisher discovers the account's Workers subdomain. Local preparation and preview require no
credentials or `TILES_ORIGIN`. Publishing is
separate from `npm run deploy`, which updates shared Worker code. The editor/API are never deployed.

Candidates and per-region successful-publication records live in `data/publications/`; back this up
with the artwork. Successful uploads are followed by switching the selected region's pointer. Failure before
activation retains the old active release and the candidate for retry. A lost activation response
can leave the live result uncertain; check the region before retrying. No existing static archive, painting or legacy
published state is deleted or automatically migrated. Old releases are not automatically cleaned up.
The local lock does not coordinate publishers running on different machines; use one publishing
checkout at a time. OSM uploads remain outside the editor.

## Paint selected tiles

Choose **Selected tiles · detailed previews** in either painting-mode selector. Open the preview, click tiles to toggle them, then click **Paint N selected tiles**. Dragging still pans and scrolling still zooms. Tile cells also support Tab followed by Enter or Space; **Clear selection** resets them. Empty cells outside the rendered area cannot be selected.

The preview combines the newest compatible detailed painted tiles, then a whole-area draft if available, then the raw render in any remaining gaps. Completed tiles from earlier jobs remain visible. New tiles appear as they finish without resetting your viewport. Compatibility requires the same area, render provenance, camera and painting style. Opening selected-tile mode on an older preview prepares a mixed snapshot from its compatible paintings and raw render without another map build or changing a running job record.

Selected tiles are painted individually at 1024 pixels using the saved local style and existing Codex CLI. They retain the same render/height/reference inputs, geometry checks, playground/bus-stop instructions and exact business-sign restoration. Progress counts selected tiles. A failed tile leaves earlier completed images available. These are isolated previews; adjacent selected paints may have seams. Final overlapping-window painting remains the route to seamless exportable artwork.

Selected previews live in their editor job's `art/paint/` directory. They do not change the final-art selection or published map. Mixed preview versions keep immutable raw/painted source snapshots, so a later job does not modify an older preview. No image generation starts until the paint button is pressed.

### Painting estimates

The sidebar and preview automatically show the planned image count, estimated Codex tokens and USD output cost. No rate entry is needed. A quick draft uses one image; selected painting uses the selection count. Final painting counts the unique overlapping windows touching the actual render tiles using the same function as the painter, including sparse and negative tile grids. Its full-pass estimate can be reduced by saved windows or reused sea textures; retries can increase usage. Older previews obtain counts from their render manifest.

The baseline is approximately 45,000 CLI-reported Codex tokens per image, rounded from the median of seven completed selected-tile runs (27,158–51,848 tokens, median 45,363). Applying it to draft and final windows is an extrapolation; it is not a complete image-tool or seat-quota measurement. USD uses $0.211/image from [OpenAI’s published GPT-Image-2 high-quality 1024×1024 output reference](https://developers.openai.com/api/docs/guides/image-generation#historical-output-costs), checked 2026-11-14. This is output-only API pricing, not a claim about Codex’s underlying image model/quality or actual charges. Input-token charges, style analysis and retries are excluded. Raw rendering shows its tile count and no image-generation cost. Any text-only 3D style compilation contributes actual reported Codex usage to the job; local compute and data-service costs are excluded.

### Reported Codex usage and seat allowance

AI jobs show reported input tokens, cached input tokens (a subset of input), output tokens and input-plus-output totals. The wrapper runs `codex exec --json`; each completed-turn usage event updates the current job through the existing worker IPC and SSE stream. Classification, 3D style compilation, painting and retries are included when Codex reports them. Per-call cumulative reports are deduplicated, saved with the job, and survive editor reloads. Counts are not predictions: no usage is invented while a turn is still running, and unreported usage from interrupted/failed turns may be absent. This counter is not a complete separate image-token bill or a seat allowance percentage.

**Seat allowance** uses Codex's read-only `account/rateLimits/read` app-server method with its existing login. The editor displays the returned quota-window percentages, reset times and last-check time, without reading or returning authentication credentials. Results are cached for one minute, refreshed while an AI job is active, and can be requested with **Refresh seat status**. Codex can return weekly-only windows or no supported status; unavailable status never blocks painting. The usage-dashboard link remains available. No model turn, API-key billing, credit purchase or quota reset is started by reading status.

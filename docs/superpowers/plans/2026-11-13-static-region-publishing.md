# Static region publishing implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Prepare, preview and publish one mixed-map region at a time to paths on one Cloudflare Worker, with no R2 requirement.

**Architecture:** Keep a complete durable static release under `data/publications/`, snapshot mixed imagery using existing editor logic, export only the map pyramid, and build Astro with a candidate directory. Publishing retains other released regions and Wrangler reuses unchanged assets. The local editor runs preparation and deployment as durable jobs sharing the existing build lock.

**Tech Stack:** Existing TypeScript, sharp, Astro, Wrangler, node:test; no new dependencies.

## Global Constraints

- One Worker, region paths; no R2 requirement for static preparation, build, preview or deployment.
- Mixed detailed paint > compatible draft > raw. Reuse mixedPreview compatibility and source snapshots. No painting launched by publishing.
- Only the mixed map pyramid. AVIF, current zooms/resolution; no raw-toggle or duplicate fallback pyramid for static publications.
- Preserve existing pipeline R2 commands where practical and all data/derived, data/web-state and remote data. Never stop the user's dev server. Check for running film.ts before web edits (checked: none on 2026-11-13 before dispatch).
- 20,000 files total, 25 MiB per asset. Fail before deployment if exceeded.
- No live deployment during implementation or tests; mock Wrangler. The user must explicitly invoke Publish/deploy for an outward-facing update.
- Public config and assets contain no secrets or editor API. Preserve all attribution and camera coordinates.

## Shared interfaces

`STATIC_PUBLICATION_DIR` is an absolute candidate directory containing `world.json` (shared World schema), `regions/<region>/...` (complete exported assets), and `site/` (built public viewer plus copied region assets). `data/publications/current.json` points to the last successfully deployed candidate by id; candidate directories are immutable after preparation. Their location is `data/publications/releases/<uuid>/`.

Core module `pipeline/src/publication.ts` exports:

```ts
export type Publication = {
  id: string; region: string; directory: string; revision: string;
  areas: string[]; excluded: string[];
  coverage: { painted: number; draft: number; raw: number };
  files: number; bytes: number; path: string; url?: string;
};
export async function preparePublication(root: string, region: string, log?: (message: string) => void): Promise<Publication>;
export async function deployPublication(root: string, id: string, log?: (message: string) => void): Promise<Publication>;
export async function readPublication(root: string, id: string): Promise<Publication>;
```

Preparation and deployment functions run while caller holds the existing BuildManager lock. CLI must acquire that lock too. Logs are progress lines; the editor persists them. Deployment checks revision, current-release identity and candidate assets before Wrangler; only successful deployment advances current.json. Preserve candidates after failure. `path` is the public `/<region>` path, with city aliases generated separately. Resolve and validate all region/id inputs before filesystem use.

### Task 1: Core preparation, map export and deployment

**Ownership:** `pipeline/src/publication*.ts`, `pipeline/src/export.ts`, `pipeline/src/publish.ts`, `pipeline/src/paths.ts` only if needed, publication tests under `pipeline/test/`, root/package scripts if required. Do not edit web or editor files. Existing BuildManager and mixedPreview may be consumed from the pipeline's local publishing tool.

**Consumes:** WorldStore/readBuildWorld/checkManifest/BuildManager/mixedPreview and preview-source snapshots. **Produces:** Shared publication API and STATIC_PUBLICATION_DIR interface above.

- [ ] Test mixing/fallback compatibility through existing mixedPreview, incomplete area exclusion, stale geometry rejection, map-only tile indices, full candidate assembly preserving another region, asset limits and failed deployment state with temporary fixtures.
- [ ] Adapt export with an explicit static input/output path, full export and map-only option. Do not reuse incremental R2 state in this mode. Prefer existing export code over a second tile encoder. Use snapshotted mixed 1024px tiles and original terrain/roads inputs; isolate all output from data/web and data/web-state. Refactor main behind an entry guard if importing export is needed. Ensure no R2 fetch in a complete static export, including previews and unchanged-neighbour reads.
- [ ] Implement preparation with provenance checks and region selection against saved world; skip areas without manifests, fail bad existing manifests, snapshot mixed paint/draft/raw tiles, include legacy/final painting according to editor selection. Copy previous released regions, merge only selected region config and city/area views, build via `STATIC_PUBLICATION_DIR=<candidate>` and `npm run build`, copy complete regions into site, then validate count/sizes. Save publication JSON only after successful preparation.
- [ ] Implement deployment validation, streamed Wrangler output, optional custom domain otherwise workers.dev, capture public URL, atomic current.json update on success. Support injected subprocess runners in tests without adding production configuration options.
- [ ] Route `npm run publish -- <region>` through static preparation, prompt and deploy. Support `--prepare-only`, log candidate preview instructions and preserve an explicit legacy R2 route if needed. Root `npm run deploy` must not accidentally deploy an incomplete static release; coordinate any change with root agent.
- [ ] Run publication tests and pipeline tsc; report exact results and commit only owned files.

### Task 2: Static public viewer and routes

**Ownership:** `web/` files, `wrangler.jsonc` only if essential; tests under `web/test/`. Do not edit pipeline/editor files. **Consumes:** STATIC_PUBLICATION_DIR layout and World snapshot. **Produces:** `site/` public bundle built through existing `npm run build`, supporting paths for all included regions/cities and same-origin assets.

- [ ] Create a small server-only helper to load the candidate World and metadata from STATIC_PUBLICATION_DIR. Existing no-env dev may read the successful static archive; existing configured R2 dev remains usable. Avoid build-time network requests in static mode.
- [ ] Adapt Astro config and MapPage/pages to build from published snapshots, same-origin `/regions`, candidate-only routes and region views with no city. Use `/<region>` plus existing city routes; resolve duplicate identifiers deterministically and reject cross-region collisions. Root opens an available published region. Region views fit bounds rather than unrelated default city coordinates.
- [ ] Client projection must use published camera data (not potentially changed current shared config); pass page view and region settings in escaped dataset/script data. Make raw toggle unavailable for map-only publications. Do not request absent legacy WebP indices when AVIF-only static metadata is present; show a clear unsupported-browser state if necessary. Keep traffic and attribution intact.
- [ ] Build candidate metadata preloads and social preview from local exported images; omit unavailable old OG links. Cache mutable world metadata briefly and hashed/query-versioned assets correctly through static `_headers`.
- [ ] Add focused helper/route tests and run web typecheck/build with fixture STATIC_PUBLICATION_DIR, without R2 vars. Inspect generated URLs; report results and commit owned files.

### Task 3: Local editor publication flow

**Ownership:** new `editor/server/publication*.ts`, editor API/build lock extension if essential, `editor/src/publication-panel.ts`, `editor/src/editor.ts`, `editor/src/pages/index.astro`, necessary editor styling, editor publication tests. Do not edit pipeline/web files.

**Consumes:** Shared publication API from Task 1 and candidate site directory. **Produces:** Region-level prepare/preview/publish/status controls and local API.

- [ ] Add a durable publication job manager and worker using the existing BuildManager lock conventions (including child/process ownership and interrupted recovery). Reuse existing job machinery where smaller. Preparing and publishing may outlive browser reload; no hosted APIs and preserve Host/Origin/loopback checks.
- [ ] Expose strict JSON region/revision prepare endpoint, id/revision publish endpoint, durable status/log endpoint, and loopback-only candidate preview. Preview the actual prepared public viewer; absolute /regions and /_astro requests must resolve to that candidate. A dedicated loopback static preview server is acceptable; prevent traversal and do not expose other filesystem files or bind publicly. Restore a preview after server reload when requested.
- [ ] Add region-level panel with Prepare publication, included/excluded/coverage and file allowance, Preview publication, explicit Publish, public link and Copy link. Respect dirty drafts, saved revisions, active build/config lock and failure/retry states. Never automatically deploy after preparation.
- [ ] Use SSE status conventions or bounded polling for this new flow; provide progress/log output and lock other mutating controls during work. Preserve existing build/paint behavior and accessible controls.
- [ ] Test API input/security checks, shared lock behavior, reload/status recovery, stale ids/revisions, mocked preparation/deployment and preview routing with temp fixtures. Run editor/shared tests and typechecks and commit owned files.

### Task 4: Integrate, review and verify

**Ownership:** root agent coordinates fixes and documentation (`README.md`, `editor/README.md`, `.env.example`, approved spec/plan). No data deletion or deployment.

- [ ] Review each task diff against the spec and owned tests. Resolve interface mismatches and run pipeline tsc, shared/editor tests/typechecks, web check and editor build.
- [ ] Start only task-owned local servers; open a prepared mixed fixture or real local candidate. Verify region opening, deep zoom, source mix, credit lines, traffic and same-origin network requests. Mock or avoid live OSM requests in UI tests.
- [ ] Update publishing/setup docs and mark this ledger with test results. Review the combined diff; fix important findings and rerun only affected checks.

## Progress

- User approved single-worker mixed-map-only direction.
- Task 1 implemented in c4c4e58; fixes in 3c91f96; fixture tests, interruption test and pipeline typecheck passed; core review clean.
- Task 2 implemented in bef5434 and 56369f2; fixes in b2a2d88; web tests/typecheck/no-R2 build passed; review clean.
- Task 3 implemented in 50d608a; fixes in 2451654; editor/shared tests, typechecks and editor build passed; review clean.
- Integration: expanded editor browser smoke passed, including mocked prepare/reload/preview/failed-publish retry/full region URL. All writes/services mocked; real configuration unchanged.
- Actual editor preparation succeeded for israel-center with kohav-yair: 8 detailed painted tiles, 512 draft tiles, 2,827 total static files, 13,550,780 bytes; tlv-core and rothschild excluded as unbuilt. Local preview opens, deep zoom and traffic work, credits visible, all requested assets same-origin, no raw/legacy requests or browser console errors. No deployment requested or performed.
- Broader pipeline suite: 59 passed, 1 optional browser-render test skipped. Subsequent core/CLI fixes passed their covering tests; shared/editor/web checks passed as reported above.
- Unsupported-AVIF browser simulation showed the update-browser message with zero map/fallback tile requests. Public viewer keyboard raw toggle made no photo requests; zoom, snapshot camera and traffic checks passed.
- Final whole-change review clean (d7c9e3b..fb5c206). Implementation complete; local candidate ready in editor. Live Cloudflare upload and effective production headers intentionally unverified because no deployment was requested.

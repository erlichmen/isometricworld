# Independent R2 Region Publishing Implementation Plan

> **For agentic workers:** Use subagent-driven-development task by task; root integrates editor/docs and reviews each delivery.

**Goal:** Publish one region's mixed map and viewer to R2 without redeploying other regions or the shared Worker.

**Architecture:** Self-contained UUID releases; independent per-region activation pointer; optional stable city aliases; a shared R2-bound Worker resolves public routes and serves immutable release assets.

**Tech Stack:** Existing TypeScript, Astro, sharp, Wrangler, Cloudflare R2 REST uploads and R2 Worker binding; no new dependencies.

## Global Constraints

- No Cloudflare writes, deployment, AI generation, source-art replacement, protected-data deletion or server stop while implementing/testing.
- Preserve credits, analytics, camera/tile coordinates, mixed snapshot selection, integrity/source checks, process locks and strict loopback API validation.
- Only selected-region content is prepared/uploaded. Activation is last; no remote deletes. Prior static archives remain intact; use explicit new format and per-region success records.
- Protocol and layout are in the approved design spec. Every Worker and publisher implementation must share these exact paths/shapes.
- Existing local lock serializes publishers on this machine; cross-machine concurrency is unsupported and must be documented.

### Task 1: Worker routing and release protocol

**Ownership:** `worker/index.ts`, new `worker/regions.ts`, shared pure protocol module if needed, Worker tests, `wrangler.jsonc`, deployment CLI/package entry only. Do not edit publication/preview/editor/astro files.

- [x] Read design spec. Define and validate exact `version:1` pointer/alias shapes and safe UUID release keys in a small shared module if that avoids duplication. Export protocol types/helpers for publisher use; coordinate signatures with root.
- [x] Add mocked R2 regression tests for `/alpha`, new `/beta`, city aliases, removed aliases, invalid pointers, unsafe keys, missing pages, `/`, GET/HEAD/ETag, immutable assets, unknown routes, and preserved `/p/*` analytics handling.
- [x] Route via `regions/<slug>/current.json`, else `routes/<slug>.json` then owning pointer. Check current routes and ownership. Pages come from that release's `site/<slug>/index.html` or `<slug>.html`. Public assets only under validated `/releases/<uuid>/{site,regions}/...`; no source/candidate metadata. Use private R2 binding `TILES` to bucket `isometricworldtiles`. Use response metadata and appropriate caching; pointers cannot be immutable-cached.
- [x] Bind R2 and run Worker for dynamic requests. Restore separate `npm run deploy` to build/deploy shared viewer Worker (not publication upload). Preserve existing CLI confirmation expectations. Do not run deploy.
- [x] Run Worker tests and appropriate typecheck, commit owned files, report exact interface/tests and limitations to `/private/tmp/r2-worker-report.md`.

### Task 2: Region release preparation/upload/preview

**Ownership:** `pipeline/src/publication.ts`, new R2 uploader module, `pipeline/src/publication-cli.ts`, `pipeline/src/publish.ts`, `web/astro.config.mjs`, `web/src/server/publication.mjs`, `web/src/components/MapPage.astro`, `web/src/scripts/map.ts` only if needed, `editor/server/publication-preview.ts`, relevant pipeline/web/editor publication tests. Do not edit Worker or editor UI/docs. No film render may be active during web edits.

- [x] Reuse existing mixed snapshot code, export and build; remove previous-region copying/global base dependency and static asset limits. Produce only selected region. New `format:'r2-region-v1'` metadata rejects old static candidate publishing. Inventory remains symlink-safe and verifies integrity/source freshness.
- [x] Build with `STATIC_PUBLICATION_DIR=<candidate>` plus explicit release UUID build env. Astro asset base `/releases/<uuid>/site/`; map origin `/releases/<uuid>`. Canonical links remain public root slugs. Preview maps versioned URLs to candidate files and root region/city routes to built HTML; analytics disabled locally. Preserve legacy archive preview support.
- [x] Extract/reuse legacy paced REST uploader, refreshing Wrangler OAuth if needed, environment from root `.env` (never print credentials), MIME/cache metadata and stored-size verification. Injectable fake transport/runner tests must never use network. Upload `site/` and `regions/` only below immutable `releases/<id>/`. Check route ownership before writes, preserve home, aliases before activation, region pointer last. Verify remote uploads before activating. Use per-region local successful record. Document/reject conflicting non-region route ownership. Preserve old release on failure and retry same candidate safely.
- [x] CLI remains Prepare/Preview/confirm Publish and prepare-only; remove misleading static limits. Keep editor core `preparePublication/deployPublication/readPublication` interface unless root is notified.
- [x] Tests exercise two independent regions, failed upload/activation, aliases/collisions/removals, legacy candidate rejection, >20k assets allowed, no source/art changes and source/integrity checks. Run focused publication/preview tests and pipeline/web/editor typechecks. Commit owned files; report to `/private/tmp/r2-publication-report.md`.

### Task 3: Editor integration, docs and real local review

**Ownership:** root handles `editor/src/publication-panel.ts`, relevant UI smoke fixtures, README/editor README/.env.example/AGENTS hosting guidance, this progress record.

- [x] Replace 20k/25MiB static summary with R2 region target and totals; preserve disabled/error/lock states and Prepare/Preview/Publish behavior. Cover changed browser summary with existing smoke test.
- [x] Document private R2 binding, authentication, first Worker rollout versus independent region upload, per-region state, local-only preparation, retained archives, no cross-machine concurrent publishing and no automatic cleanup.
- [x] Prepare actual saved region locally with the new path (no upload); open versioned candidate preview, verify page/assets/tiles, credits and traffic, no console errors. Do not stop existing server.
- [x] Review task changes and whole integration, fix important findings, run necessary targeted tests/typechecks, record concrete results and local preview artifact. Commit root files and report no production changes.

## Progress

- User approved R2 and fully independent new-region URLs. Design/spec self-reviewed.
- Task 1 complete (`181addb`, `8153849`, `8b42d7e`): nine fake-R2/deployment tests, Worker/shared typechecks passed; task review clean after npm argument-forwarding correction.
- Task 2 complete (`cd73f1d`, `779690b`, `fb9e934`): publisher, versioned viewer and preview; task review clean after preview-root containment and bundled-root fixes. URL uses SITE_DOMAIN, explicit SITE_ORIGIN, or readonly account-subdomain discovery.
- Root editor summary/browser fixture implemented; editor typecheck and complete browser smoke passed. Docs updated for private binding and independent release flow.
- Cloudflare account check: account ID unset; Wrangler saved login expired. No live uploads/deployments attempted; local work can proceed without credentials.
- Packaged `npm run test:publication` passes 33 tests, including Worker routing. Focused editor/CLI publication tests and pipeline/web/editor/Worker/shared typechecks passed. The shared-Worker build succeeds with no `web/dist/regions` directory.
- Real local candidate `66051e3b-73df-4067-86bd-551409f04d5a`: only israel-center, 2,825 files / 12,491,112 bytes; kohav-yair included, tlv-core/rothschild excluded as unbuilt. Preview at http://127.0.0.1:50513/israel-center; versioned map/code assets, traffic, credits, zero browser errors or failed responses. Screenshot `.playwright-mcp/r2-region-publication.png`.
- Actual coverage is raw520, painted0/draft0. Current render provenance831da525 differs from selected paints3187483b; older drafts also predate the current manifest. Existing compatibility checks correctly omit them; no artwork was retagged/replaced/generated.
- Root integration complete. Final review found one shared-build concurrency issue; fixed `6185030` by holding the existing publication lock after confirmation through build and Wrangler, with finally release. Eleven Worker/deployment tests plus pipeline/Worker typechecks passed; final correction review approved with no open important findings. No Cloudflare writes or deployment.

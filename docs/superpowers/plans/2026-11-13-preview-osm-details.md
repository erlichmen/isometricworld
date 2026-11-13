# Preview OSM details implementation plan

> **For agentic workers:** Use subagent-driven-development for two independent owned tasks, followed by integration review.

**Goal:** Show downloaded OSM building/street details under the mouse in the editor's isometric preview.

**Architecture:** A strict read-only local endpoint translates source-bound art coordinates through height/camera metadata and matches cached downloaded features. A debounced, cancellable tooltip calls that endpoint without affecting map gestures.

**Tech Stack:** Existing TypeScript, Astro, OpenSeadragon, sharp and node:test; no new dependencies.

## Global constraints

- Editor artwork preview only; no web/ or publication changes.
- OSM street/building details only; no coordinate display, external lookup, data fetch, painting or deployment.
- Never guess names, addresses or heights; show only downloaded tags. Explicitly identify a nearby street.
- Validate preview sourceKey against render provenance before using raw data. Read height pass to avoid road-behind-roof mismatches. Empty/unreliable pixels return null.
- Preserve gestures, selected-tile painting, old previews and protected source/artwork directories.

## Shared interface

```ts
// exported from editor/server/preview-details.ts (client imports type only)
export type PreviewDetails = {
  kind: 'building' | 'street'; osmType: 'node' | 'way' | 'relation'; osmId: number;
  tags: Record<string, string>; nearby?: boolean;
};
// BuildManager method; returns factual tags or no match
previewDetails(id: string, x: number, y: number, sourceKey: string): Promise<PreviewDetails | null>;
```

`GET /api/editor/builds/<uuid>/details?x=<global-art-x>&y=<global-art-y>&source=<64hex-render-sourceKey>` accepts exactly one of each field and no extras. Success returns JSON detail/null with no-store; invalid input is 400, stale render is 409. Retain existing Host/Origin/loopback guards. Client global art coordinates are `(grid.minX + imageX/grid.tilePixels)*1024`, and likewise for y; only request when the displayed tiled preview has a reliable PaintGrid and sourceKey. Render tile size is 1024 art pixels regardless of detail-preview resolution.

### Task 1: Local lookup service and API

Ownership: editor/server/preview-details.ts, builds.ts, api.ts and focused server/API tests. Do not edit editor/src, README or pipeline code. Consume existing camera.pixelToLlh/useRegion, readHeights, downloaded osm.json/roads.json and existing OSM geometry conversion where suitable. Keep all async reads before synchronous shared-camera initialization/inversion, or otherwise isolate camera state across concurrent requests.

- [x] Implement bounded cached reading and spatial lookup against downloaded geometries. Validate id/x/y/source, saved input/manifest camera/bounds and renderIdentity, tile coverage, height dimensions and finite height. Compare raw source freshness/provenance conservatively; do not reuse current data for a stale snapshot.
- [x] Find containing OSM building rings (respect holes) first. Match streets only within a small bounded distance based on physical road width, with nearby=true when outside the drawn road. Return source tags and OSM id, never fabricated fields.
- [x] Add BuildManager adapter and strict GET endpoint. Use no network and no new build side effects. Missing local OSM yields null; corruption/errors remain distinguishable from a normal empty match.
- [x] Test roof-vs-road matching with encoded height fixtures, holes, negative/global coordinates, no-match/absent data, stale key/camera, invalid ids/NaN/infinity/query duplicates and bounded caches. Run relevant tests/types; commit owned files and report.

### Task 2: Preview tooltip

Ownership: editor/src/preview-tooltip.ts, build-panel.ts, pages/index.astro, style.css and browser UI smoke tests only. Do not edit server files/docs/pipeline.

- [x] Attach a pointer tooltip to the existing OpenSeadragon preview, query the shared endpoint after a 200 ms hover pause and abort superseded requests. Use PaintGrid to convert displayed image coordinates to global art pixels, handling 1024/2560 preview tile pixels and negative tile origins.
- [x] Display available name/address/type/levels/height and OSM object id as plain text, without coordinates. Distinguish nearby street. No content for null/missing/stale/error; no user-facing error spam during pointer motion.
- [x] Hide/abort on pointer leave/down, dragging, animation/zoom, image replacement, modal close or mismatched area/source/job. Preserve selected-tile click, drag and keyboard gestures. Tooltip is pointer-events:none, clamped inside preview, has role=tooltip and an accessible description. Keyboard focus may inspect viewport center without stealing existing controls.
- [x] Add mocked hover/detail/null/stale-response/drag and safe-text checks to browser smoke. Verify both selected and raw/mixed preview coordinates, no coordinate strings, no extra upstream calls. Run editor typecheck/build and browser test with only mocked network/painting. Commit owned files and report.

### Task 3: Integrate and review

Root owns editor README, plan progress and integration fixes. Review each task against the design, run appropriate editor/pipeline checks, exercise real downloaded Kohav Yair data via local endpoint and preview without generating images, inspect tooltip screenshots, and verify no regressions to painting selection/publication. No live deploy or data deletion. Record tests and any limits.

## Progress

- User approved OSM-only details and local pointer-to-data server method.
- Server implemented in ccc2835; details/API tests7/7, typecheck and full editor test coverage passed after rerunning watcher/socket fixtures outside sandbox. Server review clean.
- Client implemented in d8dbebd, review fixes in 728a5db; typecheck/build/full mocked browser flow passed. Failed replacement disables inspection until recovery, and ongoing animation cancels inspection. Regression tests and re-review passed.
- Root real integration: local endpoint returned Building way702241841, name "פז - yellow", type commercial, and downloaded named street matches. Actual selected-tile preview tooltip displayed the expected data, no coordinates or console errors; drag/leave hid it without selecting tiles. Screenshot inspected at .playwright-mcp/osm-details-real.png. No source/artwork mutation, downloads, image generation or publishing.
- Root repeated the real selected-preview lookup after review fixes: same correct object, no coordinate display, zero selected tiles and no console errors. Pipeline typecheck and diff whitespace check passed.
- Final integration review found raw-rebuild inputs retain their pre-build render key. Fixed in b02889c: all requests match the current manifest and saved preview grid when present; only paint/classify inputs require their original render key. Added raw-rebuild/stale-paint/stale-grid/legacy-selection regression; details/API8/8 and editor typecheck passed. Final re-review clean; implementation complete.
- Not checked: physical touch devices, screen-reader speech or production deployment. Editor build retains its pre-existing large-chunk advisory. No live map/source data or artwork changed.

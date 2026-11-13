# Business names implementation plan

> **For agentic workers:** Use subagent-driven-development for the independent server and signage tasks; root handles the tooltip and integration.

**Goal:** Expose downloaded tenant names in preview tooltips and improve readable façade signs, verified on Kohav Yair93,-23 without replacing saved artwork.

**Architecture:** Extend the existing local lookup with building-contained downloaded POIs. Improve the existing businessSigns/signTexture path and render an isolated transparent signs pass against cached geometry, compositing it onto a copy of current art.

**Tech Stack:** Existing TypeScript, sharp, three.js, Playwright, esbuild and node:test; no new dependencies.

## Constraints

- No downloads, AI generation, publication, protected-data deletion or original image/job/manifest/state replacement.
- Only factual downloaded names. Business tenants remain distinct from building name; no nearest-shop guesses.
- Preserve original scripts, existing camera/tile coordinates, façade occlusion, and previous paintings.
- Editor tooltip live fix; lettering shown first as an isolated local test before map-wide application.

## Shared interface

Extend PreviewDetails in editor/server/preview-details.ts with optional:

```ts
businesses?: Array<{ osmType: 'node'|'way'|'relation'; osmId: number; name: string }>;
```

Only return this for building hits and from unambiguous containment in that building's footprint. Exclude that building's own OSM record and duplicate IDs. Respect polygon holes; a POI assigned to overlapping footprints must be omitted. Existing kind/tags/id contracts unchanged. Root renders a separate `Mapped businesses:` list as text, showing up to6 names and an exact remaining count.

### Task 1: Downloaded business lookup

Ownership editor/server/preview-details.ts and editor/test/preview-details.test.ts only. Consume existing items.json and osm.json/roads.json caches. Reuse mapItems extraction or another existing pure helper without editing pipeline files owned by Task2. Preserve source freshness checks and cache bounds; missing items.json is normal. No writes/network. Add POI containment/holes/overlap/dedupe/no-file tests, run focused API/details tests and editor typecheck, commit owned files and report.

### Task 2: Readable façade lettering and real test tile

Ownership pipeline/src/map-items.ts, pipeline/page/map-items.ts, related pipeline tests, and a narrowly scoped test-render helper if needed. May edit ground.ts/scene.ts only where required to consume already downloaded named commercial-building tags; coordinate public signatures with root. Do not edit editor code.

- Improve deterministic wall sign allocation so collisions can use another free valid slot instead of dropping a name. Prefer camera-visible road-facing façades when a view direction is supplied by scene.ts. Keep existing caller behavior/test conventions where no camera is supplied.
- Increase physical lettering readability within each building's dimensions; never extend past façade edges or above the roof. Preserve short/long-name validation, shaping and depth occlusion. Include named commercial/industrial/retail/warehouse/office buildings from existing osm.json in the existing item path, with duplicate suppression.
- Test small buildings, multiple tenants, camera-facing placement, long names, wall limits, stable order, collisions and occlusion; use existing renderer browser fixture with installed Chrome.
- Produce actual Kohav Yair93,-23 before/after/signs PNGs under data/editor/lettering-tests. Use cached scene/terrain/features/items, reconstruct complete building set from cached scene bins if required, and render via existing renderer bundled in an isolated local browser. Preserve old render/height/manifest/jobs/artwork. Composite new signs onto a COPY of current painted snapshot with withPaintedSigns. Report exactly which names are visible/omitted and why. No AI generation.
- Commit owned source/tests only and write report with artifact paths/results.

### Task 3: Tooltip/integration/review

Root owns editor/src/preview-tooltip.ts, browser smoke fixtures, current docs and this progress ledger. Render businesses as separate plain-text lines; retain cancellation/selection behavior and no coordinates. Add browser test for multiple names/HTML escaping/dedupe display. Verify real POIs on hovered buildings in93,-23, inspect local lettering comparison and run appropriate types/tests. Review task diffs and integrated result, fix important findings, then present the local test for user review.

## Progress

- User approved both fixes and an isolated real-tile test.
- Task 1 complete: contained mapped businesses and primary-source preservation (`9168bed`, `2a5bbed`); API/details tests 12/12 and editor typecheck passed; task review clean.
- Task 2 complete: camera-visible free wall slots, named commercial buildings and isolated tile helper (`df40570`), plus terrain roof-datum correction (`41317fd`). Pipeline tests 8/8, including Chrome depth/occlusion and humped-terrain regression, and pipeline typecheck passed. Task review and roof fix re-review clean.
- Task 3 implemented (`d171a7d`): separate plain-text tenant list, deduplication and overflow count; full browser smoke passed. Real preview hover on way311568249 showed Aroma, Super-Pharm, Bank Leumi and Warehouse from cached data.
- Local artifacts: `data/editor/lettering-tests/comparison.png` (before left, after right), matching crops, transparent signs and visibility report. Eight names have visible sign pixels. Miki Miki remains tooltip-only because its curved footprint has no sufficiently long individual facade. Originals, jobs, manifests and published state were preserved; no AI generation or publication.
- Final integrated review approved with no important findings (`41317fd` source state); tests were not redundantly rerun. Task 3 complete. Lettering remains a local review candidate; map-wide refresh and old-sign cleanup were not applied.

# Bus stops and business signs implementation plan

> Execute inline in this session, following the approved bus-stops/business-signs design. Preserve unrelated working-tree edits.

**Goal:** Render mapped passenger stops and bake exact business names onto schematic storefront signs in raw and painted maps.

**Architecture:** Fetch a separate cached OSM item dataset. Ground projects passenger locations; scene matches businesses against its complete building set before binning. Renderer draws metre-scale stop meshes and sign textures and emits a depth-occluded transparent sign pass. Composite that pass after preview registration and final window blending.

**Tech stack:** Existing TypeScript, three.js, canvas, sharp, node:test and Playwright; no new dependency.

## Constraints

- OpenStreetMap only; preserve original names, region cameras, expensive artwork and published state.
- Shelter only when explicitly mapped; no road-centre stop-position shelters, invented businesses or runtime labels.
- Skip ambiguous/unusable façade placements and overlapping signs.
- Preserve terrain, depth occlusion, tile continuity, legacy areas and optional detail renders.
- Do not publish, deploy, stop dev servers or initiate a full repaint.

## Tasks

- [x] Add pure item extraction and placement in `pipeline/src/map-items.ts`, with fixture tests in `pipeline/test/map-items.test.ts`. Cover stop deduplication, road clearance, missing shelter tags, original names, inactive businesses, façade matching and collisions. Run `node_modules/.bin/tsx --test pipeline/test/map-items.test.ts`.
- [x] Extend `pipeline/src/fetch.ts` with separately cached `items.json`; project it in `pipeline/src/ground.ts`; match and bin signs alongside buildings in `pipeline/src/scene.ts`. Reuse `fetchOsm`, projection and scene binning.
- [x] Add `pipeline/page/map-items.ts` for stop geometry and exact canvas sign textures. Integrate it into `pipeline/page/renderer.ts`, dispose per-tile resources and emit an occluded transparent sign pass. Save normal/detail sign passes in `pipeline/src/render.ts`; missing new passes make a tile eligible for rendering.
- [x] Add shared image-composition support in `pipeline/src/paint-signs.ts`; use the same preview framing in `pipeline/src/paint-input.ts` and `pipeline/src/paint-preview.ts`, and composite final signs after blending in `pipeline/src/paint.ts`. Rebuild when signs change; legacy missing passes are optional. Update `pipeline/src/paint-prompt.ts` to preserve signboards without hallucinated lettering.
- [x] Update `ATTRIBUTION.md` and `README.md` with source uses, schematic placement, commands and limitations. Run focused fixtures and existing pipeline tests, pipeline/web typechecks and a synthetic browser render checking Hebrew/Latin signs, depth occlusion and tile edges. Inspect generated images. Report checks and whether any real-area repaint was performed.

## Acceptance

Small rendered fixtures show signs attached to façades and stops outside traffic lanes. Exact lettering survives deterministic composition in both preview and final tile paths. Existing playground tests pass. No published or expensive derived data is removed or automatically repainted.

## Verification result

44 pipeline tests passed; the browser fixture passed separately with Chrome and software graphics (45 total). Pipeline and web TypeScript checks passed. Visually inspected `/private/tmp/isometric-map-items/storefronts.png`: Latin and Hebrew names are upright and correctly shaped, with a metre-scale stop and shelter beside the road. No real-area fetch, repaint, export, publish or deployment was run.

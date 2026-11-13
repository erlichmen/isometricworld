# Area Generation Ghost Implementation Plan

**Goal:** Keep every selected area covered by generating its angled surroundings automatically.

**Architecture:** Reuse the camera projection and area geometry in both the editor and pipeline. Store generated bounds separately in render manifests; leave saved bboxes unchanged and support legacy exports.

**Tech Stack:** TypeScript, Leaflet, existing Node test runner and Playwright smoke test.

## Constraints

- Open data only; no new sources or dependencies.
- Preserve camera coordinates, saved areas, paintings, published state and existing dev servers.
- No expensive generation or publication during verification.

## Task 1: Camera and generation coverage

- [x] Add projection inverse and support draft region camera definitions in `pipeline/src/camera.ts`.
- [x] In `pipeline/src/areas.ts`, derive tile-aligned generation bounds with 2560 art pixels of edge fade, inverse-project the outline and conservatively bound source data for 600 m structures.
- [x] Test round trips, multiple headings, draft regions, tiny selections, negative tiles and the selected outline's full opacity in `pipeline/test/areas.test.ts`.
- [x] Use source bounds in `fetch.ts` and `ground.ts`; record raw cache bounds only after successful fetching. Render the complete tile rectangle, recording `generation` in the manifest and rerendering insufficient old coverage.
- [x] Export with the recorded outline, keeping legacy manifests on their old outline. Include the outline hash in incremental export stamps.

## Task 2: Editor and verification

- [x] Display a faint, dashed, non-interactive ghost polygon for each area in `editor/src/editor.ts`; update it on resizing and camera edits. Explain the two outlines beside the area bounds.
- [x] Extend `editor/test/ui-smoke.ts` to assert the ghost is present and updates while saved selections stay unchanged.
- [x] Run `node --import tsx --test pipeline/test/areas.test.ts pipeline/test/osm-fetch.test.ts`, editor tests, shared/pipeline/editor/web typechecks, and the existing editor smoke test against port 4322.
- [x] Document the automatic surroundings in README and editor README. Review only this task's diff; leave unrelated in-progress changes untouched.

Validation: 3 coverage/provenance tests, 9 OSM-fetch tests, 10 shared tests, 42 editor tests passed in the sandbox. The remaining 3 SSE watcher tests passed when rerun outside the sandbox. Editor browser smoke and static build passed; all four TypeScript projects passed typechecking. Real city rendering, AI painting and publication were not run.

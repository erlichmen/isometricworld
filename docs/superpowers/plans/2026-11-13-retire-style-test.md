# Retire standalone Style test implementation plan

> **For agentic workers:** Inline execution: this is one tightly coupled cleanup.

**Goal:** Replace standalone Style test creation with selected-tile painting, preserving saved results.

**Architecture:** Remove only public creation choices and their validation paths. Keep legacy saved modes and single-tile framing used by selected painting and classification.

**Tech Stack:** Existing TypeScript/Astro and node:test; no new dependencies.

## Global constraints

- Keep Quick draft, Selected tiles and Final.
- No artwork deletion, rendering, painting, deployment or web/ changes.
- Old test jobs remain readable and contribute to mixed previews.

### Task 1: Retire the action and verify compatibility

Files: editor/src/pages/index.astro, editor/src/build-panel.ts, editor/server/api.ts, editor/server/builds.ts, pipeline/src/paint-preview.ts, current README files, and existing relevant tests.

- [x] Remove `<option value="test">` from both selectors. Restore a saved `job.mode === 'test'` as creation mode `tiles`; keep historical preview/status labels. Remove the unreachable new-action label.
- [x] Remove `/api/editor/builds/test` from creation routes and `test` from BuildManager.start's accepted runtime modes. Remove `--mode test` from paint-preview's public parser; keep internal preparePaintInput framing.
- [x] Change quick-job fixtures to draft-only; assert retired API/manager/CLI creation fails before painting. Preserve legacy fixture support and add explicit mixed-preview/legacy UI coverage.
- [x] Update current docs to explain one selected tile replaces Style test. Run editor tests, selected-painter/classification tests, typechecks/build, and existing mocked browser smoke.
- [x] Inspect the scoped diff, record results and commit the cleanup.

## Verification

37 focused API/build/mixing/selected-painter/classification tests passed. Editor and pipeline typechecks, editor build and mocked browser smoke passed. Browser coverage includes both three-option menus and a legacy saved preview with stale source. No painting, rendering, deployment, web edits or existing artifact deletion. The editor build retains its existing bundle-size advisory.

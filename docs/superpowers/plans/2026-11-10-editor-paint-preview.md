# Editor AI Painting Implementation Plan

**Goal:** Start AI painting in the editor and watch the preview and counts progress.
**Architecture:** Extend existing durable build jobs with paint mode. The painter
sends optional IPC progress; the worker atomically refreshes the mixed preview.
The existing SSE stream delivers counts, logs and image versions to OpenSeadragon.
**Tech Stack:** TypeScript, Node child-process IPC, sharp, Astro, OpenSeadragon.

## Constraints

Reuse existing painting and job locks. Preserve data/derived and data/web-state.
Use existing ChatGPT/Codex authentication. No new dependency or publishing.

## Tasks

- [x] Extend editor/server/builds.ts, build-stage.ts, api.ts and build-worker.ts
  with paint jobs, validated progress, readable partial previews and atomic images.
  Add fixture tests to editor/test/builds.test.ts and route tests to api.test.ts.
- [x] Add optional progress messages and explicit exhausted-window failure to
  pipeline/src/paint.ts. Continue assembling through the existing ring loop.
- [x] Update editor/src/build-panel.ts and pages/index.astro: paint/resume buttons,
  counts, logs and in-place image replacement. Extend editor/test/ui-smoke.ts.
- [x] Update editor/README.md and README.md. Run test:editor, typecheck:editor,
  pipeline typecheck, editor build and browser smoke test against a local editor.
  Use fixture painting only; leave the user's dev servers running.

## Verification

Passed 10 shared and 36 editor tests, editor/shared and pipeline typechecks,
editor production build and the mocked browser smoke test. The browser test
checks live counts/logs, image refresh, preservation of a zoomed and panned view,
reload reconnection and resume controls after failure. Filesystem-watcher tests
and Chrome required execution outside the sandbox. No real AI run or publishing.

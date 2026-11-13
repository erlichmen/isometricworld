# Area Style and Draft Painting Implementation Plan

**Goal:** Automatically classify local style and offer quick area drafts, style
tests and final tiled painting without damaging saved art.
**Architecture:** Pipeline scripts create validated style profiles and isolated
quick previews. Existing editor jobs orchestrate classification then painting;
SSE exposes the profile and progress. User edits are saved with input provenance.
**Tech Stack:** TypeScript, Node, Codex CLI, sharp, Astro and OpenSeadragon.

## Global constraints

- Open data only; no new sources, no API keys or providers.
- Preserve existing paintings and published state; no publishing or deployment.
- Keep the existing global pipeline/configuration lock and revision checks.
- Do not restart the current stopped run or stop the user's dev server.
- No dependencies. Use fixtures for generation tests.

## Tasks

- [x] Pipeline: paint-style.ts supplies validated PaintStyle
  `{instructions,evidence,uncertainties}` and bounded tag evidence. classify.ts
  takes `area --output <style.json>`. paint-preview.ts takes
  `area --mode draft|test --style-file <style.json> --output <directory>` and
  emits preview.png and standard paint-progress IPC. paint.ts accepts
  --style-file/--output; separate source render paths from painted output.
- [x] Backend: classify job and stage, final/draft/test mode, persistent profile
  keyed by input provenance, POST builds/classify|draft|test, PUT paint-style.
  Full paint output under data/derived/<area>/paint-styles/<instructions-hash>;
  draft/test output under data/editor/jobs/<id>/art. Reuse preview generation.
- [x] UI: mode selector, analyze/save style controls, evidence/unknowns, correct
  preview labels, automatic classification status and existing progress stream.
- [x] Verification/docs: pure evidence and runner tests; fixture job/mode/style
  provenance tests; API validation and mocked browser flows; typechecks/build.

Pipeline implementation is delegated with these exact interfaces; backend/UI
integration stays in the parent. Perform a focused independent review before
completion. Existing uncommitted work belongs to this task and must be retained.

## Results

Stopped and verified the active paint process group; recorded the job as
interrupted at the user's request with 71/252 windows saved. No new paint run.
Automatic profiles, review/edit controls, draft/test/final jobs, separate style
namespaces and successful-final export selection are implemented. No new source,
dependency, API key, production export, publish or deploy was used.

Passed full editor/shared suites, focused backend rerun including export-pointer
isolation, pipeline helper/runner tests, editor/shared/pipeline typechecks, editor
production build and mocked browser smoke tests. Independent pipeline/integration
review passed after adding shared dark-patch QA and removing the last-attempt
quality bypass. Real classification/painting output was not generated for QA.

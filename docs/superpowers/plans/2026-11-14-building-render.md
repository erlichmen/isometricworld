# Building Render Implementation Plan

**Goal:** Make existing building renders read as warm illustrated miniatures.

**Architecture:** Extend the existing merged building geometry and shared shader in `pipeline/page/renderer.ts`. Preserve scene data and all render passes. Execute inline in this session.

**Tech Stack:** TypeScript, three.js GLSL, Playwright, sharp, node:test.

## Constraints

Preserve footprint and height envelopes, fixed cameras, cached artwork, existing user edits and source credits. No dependencies, external assets, publishing or web edits.

## Task 1: Building render and visual regression

- [x] Add `pipeline/test/buildings-render.test.ts` using the existing routed Chromium test pattern. Exercise six styles, concave/narrow footprints, repeatability, a recessed roof-height sample, and optional cached-data review output.
- [x] Capture the existing renderer into isolated `data/editor/building-review/before` output with `CHROME_PATH` pointing to installed Chrome.
- [x] Extend wall attributes with wall width/height, fit window bays to walls, shade frames/recesses/sills, and vary wall colours deterministically.
- [x] Lower flat roof decks slightly within the original height envelope; add inward roof rims without changing silhouettes. Reuse the merged geometry and material for all passes.
- [x] Run `npm -w pipeline run typecheck` and `node --import tsx --test pipeline/test/buildings-render.test.ts pipeline/test/map-items-render.test.ts` with installed Chrome.
- [x] Render after images into `data/editor/building-review/after`, inspect before/after crops, and adjust only if visual or regression checks fail.

The browser test, actual shared renderer, and visual review together validate shader execution, render determinism, tile alignment and sign occlusion. No network or live site is required.

## Result

Pipeline typecheck and both browser tests pass with installed Chrome. Reviewed standard/detail fixtures and `data/editor/building-review/comparison.png`. Roof depth is checked at 5.7 m for a 6 m building; repeated tile colours allow at most one channel level of GPU rounding. Façade derivatives are evaluated outside conditional branches to keep edge filtering stable. The painter’s regional LLM guidance and OSM roof tags remain disconnected from rendering; pitched/red roofs are outside this first façade pass.

# Selected tile previews implementation plan

**Goal:** Select raw render tiles to paint and inspect ready detailed paintings over compatible draft/raw imagery.

**Architecture:** Add `tiles` to existing painting jobs with validated manifest coordinates. Reuse one-image painting per selected tile. Snapshot compatible paint sources into versioned deep-zoom previews, retaining the existing raw preview layout and source provenance.

**Constraints:** Preserve final artwork, published state, running jobs and dev servers. No new dependencies or live image generation in tests. Use the existing Codex CLI and four painting inputs. Independent selected-tile images are previews, without guaranteed seamless edges.

- [x] Add shared selection validation and image-coordinate conversion, and fixture tests for sparse/negative/detail tile grids.
- [x] Extend editor job/API/stage dispatch with `tiles` and immutable validated selection; extend one-image painting to iterate only selected tiles and emit progress after each completed image. Test routing, rejection and isolated output.
- [x] Add mixed-preview source collection and versioned snapshots: newest compatible detailed tiles, then whole-area draft, then raw. Extend preview tile rendering and worker updates; test priorities, provenance, immutable snapshots and partial failures.
- [x] Add synchronized mode controls, clickable/keyboard tile selection and clear/count controls. Keep pan/zoom working and preserve the viewport during versioned tiled-image updates.
- [x] Run affected editor/pipeline tests and typechecks, inspect browser fixture, update editor documentation and report verification/limits.

## Verification

Full regression suite: 113 passed, one optional renderer test skipped. Editor browser smoke passed, including click/keyboard selection, drag panning, selected-job dispatch and preservation of the viewport during versioned mixed-preview updates. Editor, pipeline and shared typechecks passed. Focused selected-job, source-priority, legacy preview and API checks passed after the compatibility changes.

Verified the existing Kohav Yair data: 520 selectable tiles, one ready detailed painted tile and a compatible whole-area draft. Prepared a mixed selection snapshot from those sources without rewriting the job record or invoking image generation. No publish/deploy or full-area repaint was performed.

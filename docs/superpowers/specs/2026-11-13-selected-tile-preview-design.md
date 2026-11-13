# Selected-tile painting previews

## Requested behavior

Add a painting preview mode that lets the user select tiles in the raw isometric preview and ask the existing Codex painter to draw those tiles. Preserve the existing quick draft, automatic style test and final painting modes.

## Proposed workflow

Choose **Selected tiles** in the preview's painting-mode selector. Show the actual render-tile grid over the raw map. Clicking a tile toggles its selection and highlights it; dragging and scrolling continue to pan and zoom. Provide a clear-selection control and a selected count. The action reads **Paint selected tiles** and is disabled until at least one tile is selected. Use accessible controls with selection state and keyboard activation.

One existing 1024-pixel render tile is one selectable unit, regardless of the viewer's deep-zoom level or its optional 2560-pixel raw-detail image. Empty cells outside the render manifest are not selectable. Selection belongs to the saved area and matching render; clear it when those change. Selecting tiles must not start image generation.

The sidebar mode selector stays synchronized with the preview selector. Starting the selected mode from the sidebar opens the raw selection preview if a selection is still needed.

## Painting behavior

Paint selected tiles individually at the normal painter's full tile resolution using the area's saved observed guidance, suggested local character and the shared house style. Reuse classification when it is valid; otherwise use the existing classification stage first. Each selected tile receives its aligned colour and height inputs, the style reference and the tree reference through the existing Codex CLI. Preserve bus stops and playground equipment through the existing prompt; restore exact business signboards after registration using the matching sign pass.

Use deterministic tile order and the existing quality checks and error reporting. Record completed tiles as they finish and report completed/selected progress. A failure must not replace a successful preview tile with incomplete output. Keep successful results available if another selected tile fails.

Show one mixed preview in the original map positions, preserving the area's framing, pan/zoom and tile selection coordinates. Use this priority for every location:

1. A ready detailed painted tile, including completed tiles from the current job, compatible earlier selected-tile jobs and the selected final painting. Prefer the newest compatible result for a coordinate.
2. A compatible whole-area draft painting, if one is available, aligned to its recorded framing.
3. The raw render wherever neither kind of painting covers the location.

Do not hide ready painted tiles merely because another job is now selected or running. A single whole-area draft may provide the base image, but it must not replace or conceal ready detailed tile paintings. If no whole-area draft exists, painted tiles appear directly beside unpainted raw tiles. As more tiles finish, replace only their locations and preserve the current viewport. Use a deep-zoom preview so the user can inspect detailed painted tiles closely even when the base is a low-resolution overview. Keep the existing credits, including Painted with AI, visible.

Only combine results belonging to the same area, render bounds/camera and current painting style. Track the source of each ready tile and draft through the existing job metadata and framing; exclude stale or incompatible artwork rather than silently mixing locations or styles. Preserve old preview files and final paintings.

Each job records its selected tile list and stores its preview artwork separately. This mode does not update final painting selection, overwrite final artwork, publish or deploy. Independently painted tiles are previews: their shared edges are not guaranteed to match as final overlapping-window paintings do.

## Validation and integration

Extend the existing PaintMode, BuildInput, BuildJob, API route and worker arguments with the selected mode and its immutable tile coordinates. Validate requests on the server before launching Codex: require a nonempty list of unique safe-integer coordinates from the current manifest; reject malformed, unknown or out-of-manifest tiles and selections on other modes. Retain existing request-size limits, saved-config checks, render provenance and the one-active-build lock.

Derive viewer coordinates from the manifest and preview pyramid, never from the browser's current zoom-level tile addresses. Negative global render-tile coordinates must work. Use the existing preview snapshot and tile-serving mechanisms so later builds cannot mutate an older job's result.

Keep the UI additions in the editor and reuse the existing paint-input, painter, registration, sign composition and job-progress code. Do not alter the public viewer, region origin/heading, source data, existing expensive artwork or the running paint job.

## Verification

Fixture tests must cover selecting and deselecting tiles, coordinate conversion with negative origins and detail previews, server rejection of invalid selections, correct worker dispatch, one image-generation invocation per selected tile, saved style reuse, progress updates, business-sign restoration, isolated outputs and preservation of unselected tiles/final artwork. Test all mixed-preview priorities, reuse across compatible jobs, detailed tiles over a whole-area draft, raw gaps without a draft, exclusion of stale/incompatible results and preservation of the viewport during updates. Browser checks must cover pan versus click, zoom alignment, disabled/enabled controls and viewing completed selected paints. Run editor and pipeline typechecks plus the affected existing tests.

Do not use live image-generation calls for automated tests. Use fixtures for the first verification, then let the user choose real tiles to paint.

## Review

This is the proposed preview-only workflow. User review is required before implementation under the brainstorming skill.

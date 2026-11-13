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

Show the results in their original positions over the raw preview, preserving the area's framing, pan/zoom and tile selection coordinates. Use a deep-zoom preview so the user can inspect the painted tiles closely. Tiles that were not selected, or have not finished, remain raw. Keep the existing credits, including Painted with AI, visible.

Each job records its selected tile list and stores its preview artwork separately. This mode does not update final painting selection, overwrite final artwork, publish or deploy. Independently painted tiles are previews: their shared edges are not guaranteed to match as final overlapping-window paintings do.

## Validation and integration

Extend the existing PaintMode, BuildInput, BuildJob, API route and worker arguments with the selected mode and its immutable tile coordinates. Validate requests on the server before launching Codex: require a nonempty list of unique safe-integer coordinates from the current manifest; reject malformed, unknown or out-of-manifest tiles and selections on other modes. Retain existing request-size limits, saved-config checks, render provenance and the one-active-build lock.

Derive viewer coordinates from the manifest and preview pyramid, never from the browser's current zoom-level tile addresses. Negative global render-tile coordinates must work. Use the existing preview snapshot and tile-serving mechanisms so later builds cannot mutate an older job's result.

Keep the UI additions in the editor and reuse the existing paint-input, painter, registration, sign composition and job-progress code. Do not alter the public viewer, region origin/heading, source data, existing expensive artwork or the running paint job.

## Verification

Fixture tests must cover selecting and deselecting tiles, coordinate conversion with negative origins and detail previews, server rejection of invalid selections, correct worker dispatch, one image-generation invocation per selected tile, saved style reuse, progress updates, business-sign restoration, isolated outputs and preservation of unselected tiles/final artwork. Browser checks must cover pan versus click, zoom alignment, disabled/enabled controls and viewing completed selected paints. Run editor and pipeline typechecks plus the affected existing tests.

Do not use live image-generation calls for automated tests. Use fixtures for the first verification, then let the user choose real tiles to paint.

## Review

This is the proposed preview-only workflow. User review is required before implementation under the brainstorming skill.

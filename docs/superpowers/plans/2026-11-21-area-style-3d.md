# Area instructions in the 3D pipeline

**Approved intent:** Saved area painting instructions and suggested local character must control final procedural 3D buildings. Retain actual footprints, heights, coordinates and existing artwork. Start with buildings; do not remove existing painter data or change publishing.

**Design:** Snapshot the area's existing reviewed instructions into each raw build. A text-only Codex CLI call compiles them into bounded JSON building variants (wall/roof colours and materials, façade family, flat or gabled roof, pitch, height/footprint applicability). Cache by compiler version and instruction identity; never run the LLM per tile. Reject unsupported JSON fields and invalid values. Keep unsupported instruction details explicit. Feed the recipe to both Skia and Chrome and record its identity in the render manifest so edits invalidate raw render reuse. CLI loads the same saved area instructions or accepts --style-file. No style means the existing renderer remains the baseline.

Preserve mapped OSM roof/material/colour tags and building uses in optional scene metadata; these override regional defaults and prevent houses from being applied to greenhouses/utility buildings. Gabled roofs fit arbitrary concave footprints by splitting triangulated roof faces at a deterministic ridge; roof peaks remain at the input building height, and all passes use the same geometry. First supported roof shapes: flat and gabled. Other shapes remain explicit limitations.

- [x] Add validated profile types, prompt, cache/compiler and saved-style provenance loading.
- [x] Snapshot saved instructions in editor jobs and pass them to the raw render; account for compilation usage.
- [x] Carry style identity through CLI, cache invalidation, both backends and manifests.
- [x] Preserve OSM appearance metadata and render deterministic roof/material variants.
- [x] Test schema/cache/instruction edits, dispatch, concave/narrow roof bounds, native/Chrome output and sign/height consistency.
- [x] Compile the actual saved Kohav Yair instructions and render a small credited comparison in isolated review output. Keep data/derived and published artwork intact.

## Verification

Compiled the saved Kohav Yair guidance through the existing Codex CLI into four red-tile gabled-roof variants with warm plaster/stone façades. The actual text-only compilation reported 23,263 Codex tokens (22,681 input, 582 output); subsequent calls reused its cache. Unsupported vegetation/ground/detail requests remain explicit.

Rendered a credited before/after comparison from two cached tiles under `data/editor/3d-style-review/`, without rebuilding the area's derived outputs or touching published artwork. `building-comparison.png` shows the resulting residential roof and façade changes.

Validated strict recipe/schema/cache/provenance checks, bounded concave/narrow roof geometry, saved-style editor dispatch and usage accounting. Native GPU tests cover deterministic styled output, mapped-colour/roof overrides, height bounds, exact signage and worker failure/cancellation. Chrome geometry/sign tests pass. Isolated actual CLI runs verify both backends, unchanged-cache reuse, instruction-edit invalidation and partial-style protection. Pipeline and editor typechecks pass.

Editor UI smoke passed, including unsaved-instruction build blocking and existing preview controls; real configuration was unchanged. Final pipeline/editor typechecks and `git diff --check` passed.

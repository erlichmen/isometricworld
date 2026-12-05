# House façades implementation plan

Approved design: area-guided residential houses need fewer, larger windows and a single ground-floor door. Keep apartment/office patterns, footprint, height and geometry unchanged. Use the existing shared material for both rendering backends; door placement is a deterministic approximation on a visible wall, not a surveyed entrance. No extra map data or dependencies.

- [x] In `pipeline/page/renderer.ts`, assign guided residential façades a separate style index, use ~6 m window bays with fixed metre-sized openings, and pass one selected entrance position per wall to the existing shader. Keep all roof/clutter vertices' entrance attribute disabled. Draw one 1.1 × 2.2 m door with trim/handle and suppress the overlapping ground-floor window.
- [x] Extend `pipeline/test/render-skia.test.ts` with an actual GPU fixture checking sparse window counts, a ground-level door and identical height passes across façade choices. Retain deterministic rendering and mapped-tag tests. Run native/Chrome rendering checks and pipeline typecheck.
- [x] Render a credited before/after using cached Kohav Yair tiles in isolated review output. Preserve all existing derived/published files. Document approximate entrance placement and review the image.

Validated on native Skia and Chrome: shared shader compiles, house windows/ground-level door render deterministically, dense office openings remain, and height/sign passes are unchanged. The GPU fixture counts two ground-floor windows beside the entrance on a 20 m wall and checks the brown door at ground and mid-height. Renderer identity now invalidates previous guided raw tiles while reusing the compiled instruction recipe. Credited comparison: `data/editor/house-facade-review/comparison.png`. Existing area outputs were not rebuilt.

Follow-up approved: enlarge the house entrance to 1.4 × 2.6 m and show two storeys on house façades (one only below 5.2 m of wall), preserving input geometry. Add GPU checks for the wider/taller door and exactly two window rows on a tall input house; bump façade render identity to v3.

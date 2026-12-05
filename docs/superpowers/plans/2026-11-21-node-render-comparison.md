# Browser and Node Render Comparison

**Goal:** Compare actual current map output, time and memory between Chrome and Node graphics implementations.

**Architecture:** An isolated harness bundles the existing renderer. The Node adapter supplies Canvas and WebGL2, local-file fetch and PNG capture. The production renderer and data remain untouched. Execute inline.

**Packages:** Existing three.js, Playwright, sharp and esbuild; benchmark-only `gl@9.0.0-rc.10`, `canvas@3.2.3`, `skia-canvas@4.0.1`, installed under ignored `data/editor/render-comparison/deps`. The user explicitly approved the gl release candidate. Record support gaps rather than substituting an older three.js.

## Tasks

- [x] Verify native WebGL2 initialization and current renderer compatibility.
- [x] Add a worker and supervisor under `pipeline/bench/`; reuse all production geometry, shaders, terrain, signs and height passes.
- [x] Use cached Kohav Yair commercial/signage, residential and vegetation tiles, one worker, supersampling 2, output sizes 1024 and 2560.
- [x] Measure startup and per-tile end-to-end time separately. Warm each scene once and measure five repeated rounds. Include a browser control with multisample antialiasing disabled to match the gl RC. Include all three render passes and the same sharp resize/encoding path.
- [x] Sample worker plus descendant process RSS every 100 ms; report it as process-tree RSS, not GPU VRAM or unique physical memory. Run backends sequentially and leave user servers running.
- [x] Save normal/detail colour, height and sign outputs to ignored review directories. Create credited side-by-side images and numerical colour/height/alpha comparisons.
- [x] Inspect results, record installed package versions and maintenance evidence, and deliver a report with hardware, methodology and limitations.

## Checks

Assert cached source identity does not change, render outputs have expected sizes and finite timing, shaders report no errors, and all examples contain rendered content. Unsupported Node capabilities fail explicitly. No live source downloads, painting, publishing, production dependency changes or cached-tile overwrites.

## Outcome

Completed 144 tile renders: 3 scenes × 6 rounds (one warmup, five measured) × 2 resolutions × 4 backends, including the Chrome multisample-antialiasing control. All renderer assertions passed. The two benchmark TypeScript files pass standalone strict typechecking. Production renderer and scene file identity checks passed.

At 2560 px the mean warm tile times were Chrome 1.090 s, Node+Cairo 1.129 s, Node+Skia 1.143 s; estimated peak process-tree RSS was 2095, 1347 and 1293 MiB respectively. Chrome without MSAA measured 1.061 s and 2039 MiB. Native ANGLE used Apple M1 Max/OpenGL 4.1; Chrome used ANGLE/Metal. All compared height pixels agree within 1 cm. Skia has closer colour pixels, while Cairo emitted the documented GLib/GIO collision warning alongside sharp.

Reviewed all three detail contact sheets and verified the report's overview/detail switch in the in-app browser. Report: `data/editor/render-comparison/report.html`, served locally at http://127.0.0.1:8766/report.html. Raw JSON, image metrics, credited full-tile/detail comparisons and reproducible scripts are retained. The user's project servers remain running. No production dependencies, caches, images or publishing state were replaced.

## Metal follow-up

Completed 72 additional tile renders with process-local `ANGLE_DEFAULT_PLATFORM=metal`, bringing the report to 216 renders (180 measured after warmup). Both Node implementations assert that the underlying ANGLE driver reports Metal. Original OpenGL measurements and images are retained, with a backend selector in the report. These are sequential follow-up measurements, not paired interleaved trials.

At 1024 px, Metal averaged 0.308 s/tile for Cairo and 0.293 s for Skia. At 2560 px, Metal averaged 1.386 s and 1.527 s respectively, versus OpenGL 1.129 s and 1.143 s. Metal peak process RSS at 2560 px was 1334 MiB and 1397 MiB. Metal did not improve this workload. All 24 image comparisons retain identical height coverage masks and height differences at most 1 cm. Renderer assertions and standalone strict typechecking passed; all three Metal detail comparisons were visually inspected. Production rendering settings remain unchanged.

## Parallel capacity follow-up

User requested actual machine capacity. Reuse the existing benchmark worker with a shared post-warmup barrier and unique output directories; do not alter production worker settings. Scope: `pipeline/bench/render-comparison.ts`, `pipeline/bench/render-concurrency.ts`, report generator and this experiment record. Test independent Chrome, Cairo/OpenGL and Skia/OpenGL workers at 1, 2, 4, 6, 8 and 12 concurrent processes, 2560 px, 2× supersampling, three warmups plus 15 measured tiles per worker. Record wall-clock throughput, individual tile latency, sampled aggregate process RSS, OS memory headroom, swap usage and VM counters. Stop at 24 GiB renderer RSS or 15% memory headroom. Check output assertions, strict TypeScript compilation, preserved input identities and generated report. Native packages stay isolated and user servers remain running.

The independent-process test completed all 18 initial trials without renderer failures or memory-limit stops. Chrome peaked at six workers (2.930 tiles/s); Cairo at twelve (3.521 tiles/s); Skia at eight (3.821 tiles/s). Both native drivers reported Apple M1 Max/OpenGL 4.1. Sixteen-worker native follow-up trials extend the curve. System-wide swap-outs increased during the Chrome trials, so the report includes VM counter deltas alongside throughput rather than treating successful completion as comfortable desktop operation.

Because production `render.ts -j` uses one Chrome instance with multiple page contexts, additionally benchmark that actual scheduler at 1, 2, 3, 4, 6, 8, 12 and 16 pages using `pipeline/bench/render-page-capacity.ts`. Generate a benchmark-only copy with the cached bundle, isolated output directory and a repeated fixed list of 96 cached tiles (divisible by every tested page count, so every page has work). Keep source checks, page creation, scheduling, PNG encoding and file writes otherwise intact. Include cold startup and shutdown in its wall time. Verify all 96 render completions plus image dimensions and non-empty content; assert production source remains identical.

Independent-process final outcome: 20 trials, 2,358 renders (1,965 measured tiles after warmup), including sixteen-worker trials for both native backends. All succeeded without renderer errors or memory stop limits. Sixteen Cairo workers reached 3.255 tiles/s at 17.81 GiB RSS; sixteen Skia workers reached 2.884 tiles/s at 15.25 GiB. These were slower than Cairo's twelve-worker and Skia's eight-worker peaks. Checked 393 parallel height PNGs against the corresponding original single-worker outputs: all were byte-identical.

The initial repeated-tile browser-page test collided on shared `.png.tmp` names at two pages. Production normally assigns distinct tile coordinates; the benchmark now assigns each page an isolated output directory while retaining the scene coordinates and production rendering/encoding path. Retained the valid one-page baseline and reran the two-page trial successfully. No production writer or data was changed.

Production page scheduler final outcome: all eight page counts completed 96 renders each, adding 768 valid renders (3,126 valid renders across the capacity experiments). Rates for 1/2/3/4/6/8/12/16 pages were 0.878/1.625/2.338/2.637/2.548/2.688/2.488/1.814 tiles/s. No new system swap-outs occurred during these corrected trials. Recommend `-j 4`: 12.8% faster than the current three-page default, within 1.9% of the eight-page peak, at 4.95 GiB RSS versus eight pages' 7.97 GiB. Sixteen pages completed but throughput declined substantially. No production default was changed.

All four benchmark/report TypeScript files pass strict standalone compilation. Production scheduler contents remained identical, and renderer/scene mtimes predate the original baseline outputs. Report now includes the production scheduler curve, separate independent-worker curve, RSS/headroom/swap deltas, recommendations, methodology and raw JSON links. These are short cached tests with background applications left running; total GPU memory and sustained thermal/full-city behavior remain unmeasured.

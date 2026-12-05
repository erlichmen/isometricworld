# Skia Render Workers and CPU Tuning

**Goal:** Make the measured Skia/GL renderer available to CLI and editor builds with persistent workers and measured CPU defaults.

**Design:** Reuse the production three.js renderer and all output paths/passes. Add one optional asynchronous PNG capture hook to the shared renderer, a Node DOM/WebGL shim, and a bounded child-process pool. Each worker initializes once and writes a disjoint tile chunk through the existing atomic PNG output path. Keep explicit Chrome fallback. No automatic rerender, source fetch, painting or publishing. Native failures must fail the build and leave manifest unpublished; cancellation must end descendant writers before returning.

**CPU approach:** Benchmark eight Skia workers with default pools and controlled one/two/four libvips threads, plus a libuv comparison. Record effective settings, CPU use, memory and throughput. Choose measured settings and keep worker/thread overrides. Let macOS place threads on CPU cores.

**Scope:** pipeline package/lock, renderer capture hook, Node adapter/worker pool/settings/output helper, render CLI, editor build-stage arguments, targeted tests, benchmark/report and documentation. Preserve existing user changes and artwork. Pin gl 9.0.0-rc.10 (already user-approved) and skia-canvas 4.0.1.

- [x] Measure CPU pool settings with unchanged benchmark geometry.
- [x] Install pinned production dependencies and add the shared capture hook/Node runtime.
- [x] Integrate persistent workers, validated settings, failure/cancellation handling and unchanged PNG/manifest semantics.
- [x] Use the default renderer from editor builds and retain --backend chrome.
- [x] Test settings, actual colour/height/sign outputs, worker reuse/failure, CLI/editor regression and typechecking. Render only isolated cached test output.
- [x] Update the local report with effective CPU settings and real production-path throughput.

## Outcome

Pinned native dependencies are installed and Skia is the default for CLI and editor raw builds. On this 10-core/64 GiB M1 Max the bounded default is eight persistent processes, four libvips PNG threads per process, and one thread each for Skia async exports and libuv. CPU placement remains with macOS. Settings are validated and captured in editor job input; Chrome remains explicit. Smaller hosts get fewer default workers based on CPU count and total RAM.

The first eight-worker CPU sweep measured default/one/two/four PNG configurations at 2.60/2.82/2.46/3.46 warm tiles/s; raising libuv back to four with four PNG threads measured 3.35. Real production-path validation rendered 96 unique cached tiles per run, including all output writes and initialization. Clean runs without concurrent regression tests measured four PNG threads at 3.60 and 3.80 tiles/s, one at 3.32 and ten at 3.65. Four matches the ten-thread configuration with fewer threads; no statistically powered optimum is claimed. Earlier follow-up trials overlapped editor regressions and are explicitly excluded from timing conclusions, with raw data retained.

Across eleven 96-tile production runs (1,056 renders across separate jobs, not a continuous 1,000-tile stress test), 4,800 PNG comparisons verified identical bytes for all five output passes across CPU settings. The integrated Skia CLI also matched the original comparison's colour pixels exactly for commercial, residential and vegetation examples. Both CLI backend branches produced valid isolated detail manifests for three cached tiles.

Pipeline/editor typechecks and strict benchmark/test compilation passed. GPU integration checks passed for persistent reuse, missing scene bins as empty ground, 1024/2560 output, Hebrew sign texture, deterministic height, malformed scene failure, sibling shutdown and SIGTERM cancellation with no surviving worker PIDs. Chrome building-family regression passed. The editor build regression suite's 24 unchanged cases passed; three flag/config/log assertions were updated and passed targeted reruns, including missing Chrome support for Skia and explicit Chrome preflight errors.

No actual area render cache, painting, region/city camera, publication state, live site or user dev server was changed. `gl` is still the user-approved RC; sustained full-city resource behavior remains unverified.

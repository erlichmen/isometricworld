# Lossless PNG Publication Plan

**Goal:** Integrate the requested lossless PNG reduction into publishing with no extra pixel-verification pass.

**Architecture:** PNG encoding for region candidates, in-place Oxipng-o4 before content hashes, compatible Worker/viewer support; legacy AVIF behavior retained. Execute inline.

**Constraints:** No source-art/provenance changes, no production upload/deploy, no image generation, no server stop. No additional pixel comparisons. Existing intentional resizing/compositing remains.

- [x] Add shared PNG optimizer subprocess helper and encode staged tiles/previews as PNG; hash optimized bytes and log total compression savings.
- [x] Enable PNG release keys, viewer tile loading and preview MIME while retaining older AVIF support. Keep legacy export AVIF.
- [x] Update focused publication, Worker and viewer fixtures; test missing-tool failure and resulting PNG paths/MIME without testing Oxipng pixel equality.
- [x] Run focused tests/typechecks, a small local real optimizer example and public-viewer fixture, update install/hosting docs and commit. Do not run full-region publication or deploy.

## Progress

- Oxipng10.2.1 installed. Comparative copies under data/editor/png-comparison; fast results favor-o4. Implementation complete. -o4 saved 24.02% (painted, 1.17s) and 15.76% (raw, 0.97s); -o6/Zopfli saved 24.52% (32.62s) and 16.01% (147.34s).
- All 37 publication tests pass, including real local PNG export/Oxipng, PNG viewer selection without AVIF, preview markup, missing executable and legacy AVIF allowlist. The uploader/Worker MIME fixture passes all 6 tests after adding PNG coverage. Pipeline, web, shared and Worker TypeScript checks pass.
- No extra decoded-pixel checks, full-region rebuild, production publish or deployment performed.

- Astro check is blocked by its existing incompatibility with TypeScript 7.0; the candidate Astro build and direct TypeScript checks passed. Dependencies were not changed.

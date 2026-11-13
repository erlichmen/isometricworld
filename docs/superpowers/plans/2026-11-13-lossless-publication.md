# Lossless PNG Publication Plan

**Goal:** Integrate the requested lossless PNG reduction into publishing with no extra pixel-verification pass.

**Architecture:** PNG encoding for region candidates, in-place Oxipng-o4 before content hashes, compatible Worker/viewer support; legacy AVIF behavior retained. Execute inline.

**Constraints:** No source-art/provenance changes, no production upload/deploy, no image generation, no server stop. No additional pixel comparisons. Existing intentional resizing/compositing remains.

- [ ] Add shared PNG optimizer subprocess helper and encode staged tiles/previews as PNG; hash optimized bytes and log total compression savings.
- [ ] Enable PNG release keys, viewer tile loading and preview MIME while retaining older AVIF support. Keep legacy export AVIF.
- [ ] Update focused publication, Worker and viewer fixtures; test missing-tool failure and resulting PNG paths/MIME without testing Oxipng pixel equality.
- [ ] Run focused tests/typechecks, a small local real optimizer example and public-viewer fixture, update install/hosting docs and commit. Do not run full-region publication or deploy.

## Progress

- Oxipng10.2.1 installed. Comparative copies under data/editor/png-comparison; fast results favor-o4. Implementation pending.

# Detailed raw preview implementation plan

Goal: inspect 3D maps at 10 cm/pixel using progressive zoom, while retaining the 1024-pixel painter inputs and fixed geographic tile boundaries.

Architecture: render each existing 256 m square at 2560 pixels into `render-detail`; derive the existing 1024-pixel render from the same image. Raw editor previews expose a Deep Zoom descriptor and lazily compose 512-pixel preview tiles from those source tiles. Existing image previews and painting progress remain compatible.

Constraints: preserve camera coordinates, painting files, published state, credits, the running dev server and the existing Codex painting integration. Do not start AI painting or publish. Execute inline in the current session.

- [x] Add `--detail` to `pipeline/src/render.ts` and a render-size parameter in `pipeline/page/renderer.ts`; editor raw builds request detail. Validate supported output sizes and keep height/painter dimensions unchanged.
- [x] Add `editor/server/preview-tiles.ts`: bounded tile layout, Deep Zoom XML and lazy image composition with source cropping; cache completed tile responses per job. Test sparse and negative coordinates, source detail, seams, edge tiles and invalid requests.
- [x] Connect raw preview metadata in `build-worker.ts`, descriptor/tile access in `builds.ts`, validated loopback API routes in `api.ts`, and OpenSeadragon loading in `build-panel.ts`. Keep old jobs and quick/final painting previews working.
- [x] Update backend and browser fixtures for detailed previews, run editor tests and both typechecks, build a real raw preview and inspect near/far zoom plus painter-input dimensions. Document the resolution levels and source-detail limit.

Validation: 27 backend/API/pyramid tests, 10 playground/painter tests, editor browser integration, both TypeScript checks and diff checks passed. Real build `11a80cde-df56-4b22-a5cf-a9e0239b6b9e` completed 167 tiles in about 49 seconds; detail images total 133 MiB versus 40 MiB for painter inputs. The actual editor loaded preview levels 9–16, including the native detail level, without JavaScript errors or failed image responses. No AI painting or publication was started.

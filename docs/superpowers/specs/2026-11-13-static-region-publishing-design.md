# Static region publishing

## Goal

Publish a region from the local editor to Cloudflare Workers Static Assets and return a public map link. Publish the available mixed imagery without requiring final painting or R2.

Use one Worker and one public site. Each region has a path such as `/tel-aviv`; do not create a Worker or subdomain per region. **Publish region** prepares only the selected region and retains the previous releases of all other regions in the site's asset manifest. Cloudflare reuses unchanged uploaded assets; a new site version does not require re-uploading every region.

## Agreed behavior

- Publish compatible detailed paintings first, a compatible whole-area draft underneath, and raw renders in remaining gaps. Match the editor's mixed-preview selection, including its camera, render-provenance and painting-style checks.
- Preserve region origins, headings, tile coordinates and existing artwork. Publishing never starts image generation.
- Retain the existing public viewer's pan/zoom, traffic, borders, credits and deep links.
- Export only the mixed map layer for static publications. Omit the separate raw-render toggle and its tiles to conserve the shared asset allowance. Preserve AVIF; do not duplicate the pyramid in another format.
- Keep the editor and its API local. Deploy only the public viewer and its generated map assets.

## User flow

1. Select a saved region and choose **Prepare publication**. Include its areas that have complete, compatible raw render/height inputs; list areas without builds as excluded. Invalid existing inputs fail preparation rather than silently using stale imagery.
2. Preparation snapshots available mixed imagery and exports a complete candidate region. Show the included/excluded areas, painted/draft/raw coverage, total site file count, bytes and destination.
3. **Preview publication** opens the candidate in the public viewer locally. Later painting cannot change this prepared snapshot.
4. **Publish** deploys the prepared candidate together with every previously published region. Show preparation/build/deployment progress and readable failure messages using the editor's existing job conventions.
5. On success, show **Open public map** and **Copy link**, and record the deployed publication locally. Retrying a failed publication reuses its prepared inputs.

Preparing is reversible and does not update the public site. Publish is an explicit outward-facing action. Configuration edits and other pipeline jobs share the existing job lock while a publication is prepared or deployed. Reject publication if the saved configuration or source selection differs from the candidate; ask for preparation again.

## Static hosting

- Put tiles and region metadata at same-origin `/regions/<region-id>/...`; preserve the existing AVIF pyramid and tile indices. Include any supported fallback assets referenced by those indices.
- Bundle all published regions with the Astro viewer in one deployment. Cloudflare replaces the full asset set on deployment, so publishing one region must not omit earlier regions.
- Keep every required path in the new deployment manifest, including unchanged regions. Upload only new or changed content requested by Cloudflare; never regenerate another region merely because the selected region is being published. The 20,000-file Free limit applies to the combined site's manifest.
- Use a persistent, ignored local publication archive separate from `data/web/`, `data/web-state/` and expensive derived sources. Stage candidates separately and update the local successful-release record only after deployment succeeds. Retain the candidate and previous release on failures.
- Every candidate must be complete locally. Rebuild from available source artifacts or recover required previously published files from the configured public site; fail clearly if required files cannot be recovered. Do not assume the incremental export cache contains a complete region, or delete published-state records to force an export.
- Configure the build and dev overlay to read same-origin static region files without `TILES_ORIGIN`, an R2 bucket or R2 credentials. Keep old R2 data and state intact; no remote deletion or automatic migration.
- Use the existing Worker and Wrangler deployment mechanism. Support a custom `SITE_DOMAIN` when configured and a `workers.dev` address otherwise. Cloudflare authentication and account selection stay server-side; surface actionable setup errors in the local editor.
- Expose `/<city-slug>` for covered named views and `/<region-id>` as a direct public region route, opening the published coverage when no named city view exists. Only generate public routes for included regions and their covered city views. The root opens an available published view. Asset URLs remain under `/regions/<region-id>/`.
- Build previews, metadata preloads and social links from the candidate, without production R2 requests. Keep the existing analytics Worker behavior.

## Cache and limits

Use the existing content hashes for tile cache invalidation and short caching for mutable region metadata. Generate static `_headers` rules as needed; do not require a Worker invocation for each tile.

Before invoking Wrangler, check the complete staged site's asset count and each file's size. Enforce the Workers Free limits of 20,000 assets and 25 MiB per asset, allowing for the viewer and deployment control files according to Wrangler's asset handling. Report the count and offending files clearly and leave the live deployment unchanged when limits are exceeded. Never silently drop regions or tiles to fit.

Limits verified against https://developers.cloudflare.com/workers/platform/limits/#static-assets on 2026-11-13.
Asset reuse and complete-manifest requirements verified against https://developers.cloudflare.com/workers/static-assets/direct-upload/#upload-manifest on 2026-11-13.

## Scope

Changes reach the mixed-source selection/composition, pipeline export and publishing commands, static hosting configuration, viewer asset loading/routes, the editor region controls/API/job status, and publishing documentation. Reuse existing helpers rather than create a second incompatible mixed-map selector. Keep CLI publishing usable through the same preparation and deployment implementation.

No new dependencies, hosted administration, accounts for visitors, geohash grid, custom-domain purchase, automatic painting or region deletion. Do not change the renderer's resolution or promise seamless edges between isolated painted tiles.

## Verification

- Fixture-based tests prove detailed paint wins over draft, draft wins over raw, and incompatible paintings are rejected or excluded exactly as in the editor preview.
- A two-region fixture proves publishing the second region retains the first, the staged bundle has no missing referenced assets, and local build/state/source files survive preparation and deployment failures.
- Tests cover no painted inputs, no city view, missing raw inputs, stale candidates, deployment limits and successful/failed deployment bookkeeping. Mock Wrangler in automated tests; never deploy during testing.
- Run relevant pipeline/editor/shared typechecks and tests, then build the public viewer with R2 settings absent.
- Inspect a prepared local publication in a browser: deep zoom, mixed imagery, traffic, region/city links and visible attribution. Check network/console failures and ensure tile requests stay on the static origin.
- Check for a running film render before changing `web/`; do not stop the user's dev server. Actual production deployment occurs only when the user explicitly requests it or uses Publish.

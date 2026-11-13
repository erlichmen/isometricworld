# Independent R2 region publishing

User-approved direction: R2 replaces bundled map assets; publishing even a brand-new region makes its URL usable without redeploying the shared Worker.

## Architecture

One shared Worker serves the site's application assets and analytics proxy, routes region/city pages, and reads a private R2 bucket binding. Preparation retains the existing mixed detailed-paint/draft/raw selection and public-viewer build, but snapshots only the chosen region. It does not copy any previous region.

Each prepared publication uploads to `releases/<uuid>/`: `site/` contains its built HTML/JS/CSS, and `regions/<region>/` contains its tiles/data/previews. The build uses `/releases/<uuid>/site/` for application assets and `/releases/<uuid>` as the map origin. Region content and its matching viewer code remain together. Top-level URLs remain `/<region>` and the region's included city slugs.

R2 `regions/<region>/current.json` is the activation pointer: `{version:1,region,id,routes:[...],home:<slug>}`. Optional city aliases at `routes/<slug>.json` contain `{version:1,region}`; the region route itself needs no alias. The Worker resolves a slug to its owning region, verifies it remains in that region's current routes, and serves `releases/<id>/site/<slug>/index.html` (or `<slug>.html` if the existing builder emits that form). `home.json` is initialized once with `{version:1,region}`; `/` resolves the current pointer's home route. Existing home selection is retained when another region publishes. Route collisions are rejected before mutation. Removed city aliases may remain in R2 but are rejected against current routes.

Publishing validates sources/configuration and candidate integrity, uploads only this immutable release, verifies upload sizes, writes new city aliases, then activates only its region pointer last. Failure before activation retains the old region. Failed uploads retain the local candidate for retry. No remote deletes or automatic archival cleanup. A local per-region successful-publication record replaces the single global current record for new R2 publications. Legacy static archives and protected data remain intact and cannot accidentally be published as the new format.

The Worker accepts only validated release UUID paths and known public asset paths inside them; it never exposes publication metadata, source snapshots, or arbitrary bucket keys. GET/HEAD support, HTTP content metadata, ETags, immutable asset caching and short/no-cache activation reads preserve correctness. Analytics behavior and credits remain intact. R2 is bound directly; no public bucket/custom tile domain is required.

## Alternatives

- Recommended: self-contained region releases and Worker routing as above. Reuses the current public build and avoids a runtime HTML templating system.
- Restore the old R2 uploader alone: smaller, but new routes still require viewer deployment and its separate export path misses the editor's current mixed snapshots.
- Generic client-only shell and global route catalog: would require rebuilding page metadata/preview/credits behavior and introduces shared catalog updates for each publish.

## Editor, CLI, and deployment

Keep Prepare → Preview → Publish; local preview serves precisely the selected candidate using the same versioned asset URLs. Remove static asset-count/per-file limits from the map publication summary and validation. Clearly show R2 target and file/byte totals. `npm run publish -- <region> [--prepare-only]` prepares/publishes just that region; CLI upload still asks confirmation unless `--yes` is explicit. `npm run deploy` deploys the shared Worker/application only and remains outward-facing. New publication format is explicitly versioned. No Cloudflare writes occur during this implementation/testing.

## Validation and limits

Mock R2 tests prove Alpha/Beta isolation, new-region routing, aliases/removals/collisions, activation ordering/failure retention, source/integrity rejection, unsafe-key rejection and cache/HEAD behavior. Existing local publication preview, process locks, tooltip/selection and mixed-paint tests remain covered. Run focused suites, TypeScript checks, a real local prepared region and local public-viewer browser check. Do not publish, deploy, generate AI art, stop the user's server, or change camera coordinates/source paintings.

Publishing is serialized by the existing local lock. Concurrent publishers from different machines are not supported; document this explicitly. Immutable releases accumulate until an explicit future cleanup. First rollout needs one shared-Worker deployment and R2 binding; subsequent region publishing needs no viewer deployment. Previously deployed static assets are not silently migrated or deleted.

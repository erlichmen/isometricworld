# One OSM load action

The user requested one **Load area OSM** action because separate inspection and refresh downloads cost time and require an unnecessary choice.

## Behavior

- Keep one editor OSM button beside the geographic map; remove the separate refresh button and its client handler.
- Require a saved area and matching revision. Load the same buildings/trees, roads, ground and mapped-item files that the pipeline consumes.
- Keep sources indefinitely without automatic expiry. An explicit Load area OSM click downloads fresh data, bypassing complete files and patch caches. Preview builds reuse the saved datasets and can resume missing work from cached patches.
- Keep Build isometric preview separate. Loading does not render or paint; building reuses these OSM sources and obtains other required open sources normally.
- Preserve the existing CLI force-refresh option and legacy API refresh route for compatibility.

## Implementation

`pipeline/src/osm-data.ts` owns the existing query definitions and complete-file reuse; `fetch.ts` and `editor/server/osm.ts` call it. The inspector converts and deduplicates those shared elements rather than querying a separate dataset. OSM coverage has its own marker so loading OSM alone never claims that municipal/DEM downloads are complete.

`BuildManager.loadOsm` checks saved configuration, existing render geometry and raw provenance under the global build/save/publication lock. It records the verified area/camera before download so loaded files can safely feed the first build. Client controls exclude concurrent writes and stale selection results.

## Limits and preservation

Keep the existing 0.05-degree per-dimension inspector limit and 20 MiB feature response limit. The existing pipeline provides bounded sequential queries, provider fallback, optional overpass.ch credentials, atomic dataset replacement and cached retries. Keep the editor server running while downloads finish. Region cameras, saved paintings, derived renders, publication state and old inspector caches remain intact. No new sources or dependencies.

## Validation

Unit tests cover shared cache reuse, migration, missing/corrupt-file recovery, changed coverage, inspector conversion and API shapes. Build-manager tests cover configuration checks, exclusive writers, no automatic render and subsequent build reuse. Browser smoke tests cover the single action, saved-area requirement, loading state, disabled build/edit controls and unchanged real configuration.

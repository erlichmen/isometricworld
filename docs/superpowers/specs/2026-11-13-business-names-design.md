# Business names in tooltips and façade lettering

The user reported missing names on Kohav Yair tile93,-23, confirmed both tooltip and imagery, and approved fixing both with a local test while preserving existing paintings.

Downloaded names exist in data/raw/kohav-yair/items.json as separate POIs. Hover currently reads only OSM building footprints and roads. Return factual mapped businesses contained by the hovered building, separately from that building's own tags. Do not rename a building after an arbitrary nearby business. Respect holes and ambiguous overlapping footprints. Reuse existing POI extraction/filtering where suitable; no new source/download.

The renderer already emits/restores exact shaped façade text, but current signs are very small and some mapped tenants are omitted by placement/collision rules. Improve schematic sign size/layout, fit signs within walls, prefer camera-visible road-facing façades, and retain occlusion and exact original-script names. Include named commercial/industrial building records already downloaded even when they lack shop tags. Skip uncertain assignments rather than invent names. Update the existing renderer pipeline, not AI prompts alone.

Produce an isolated signs-only render and text-restored copy of existing selected painting93,-23 for visual review. Store test outputs under ignored data/editor/lettering-tests. Do not overwrite manifest, render/height passes, paintings, saved job snapshots or published state, and do not start image generation or publish. The actual map's lettering can be refreshed after the user reviews this test.

Validate POI containment/holes/ambiguity/duplicates and missing data, safe tooltip rendering, sign allocation/readability and camera facing, physical height/wall bounds and depth occlusion. Compare the real test tile before/after and retain source credits.

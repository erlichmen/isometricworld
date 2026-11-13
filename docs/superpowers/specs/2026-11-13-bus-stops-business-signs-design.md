# Bus stops and painted business signs

## Approved intent

Include physical bus stops in the isometric scene using the same render-to-paint approach as playground equipment. Include businesses with their actual names on storefront signs, as requested by the user. Names belong to the map imagery rather than floating viewer labels.

## Sources and scope

Use OpenStreetMap only, through the existing Overpass downloader. Fetch bus stops and bus platforms, including shelter tags, and named active shops, food/drink venues, services and offices. Preserve `name` in its original script. Skip unnamed, disused and abandoned businesses. Do not infer brands, logos, opening hours or unrecorded shelter availability.

Extend the existing OSM entry in ATTRIBUTION.md to describe these uses. OSM is already in region credits and the map footer; no new provider is introduced.

## Bus stops

Convert mapped passenger waiting locations into ground features. Deduplicate alternate stop/platform representations locally; road-centre vehicle stop positions must not become shelters in traffic lanes. Place simple metre-scale signs at usable passenger locations and add a schematic roof, supports and bench only when a shelter is explicitly recorded. Orient objects using the adjacent road, without changing road geometry or the region camera. Skip locations whose placement cannot be established safely.

Add these meshes to the existing renderer so they participate in both colour and height passes, terrain placement and normal building occlusion. Tell the painter to preserve their position and type, as it does playground equipment. Physical design is schematic, not a surveyed reconstruction.

## Business signs

Match mapped businesses to their containing building or a nearby unambiguous street-facing façade. A sign must remain attached to that building: do not create standalone buildings or move a name to a different block. Omit businesses where a usable façade cannot be established. Keep multiple signs separated; omit signs that do not fit rather than overlap them or relocate them to unrelated buildings.

Render schematic signboards with the exact business name using browser canvas text, including original-script shaping and right-to-left text. Keep lettering within the signboard and use a minimum readable size; do not truncate or translate names. Size and placement are illustrative and must not be described as surveyed signage.

The image model can repaint the board and surrounding façade but must not invent business lettering. Preserve deterministic lettering in a separate transparent, depth-occluded sign pass and composite it into the final painted image after geometry correction. This is baked imagery, with perspective and occlusion from the same orthographic camera, not a runtime label layer. Cover both editor draft/test previews and final tiled painting, including tile/window seams and assembly. No image-model spelling guarantees are assumed.

## Integration and cache behavior

Keep the existing fetch → ground/scene → render → paint → export flow. Extend cached source/version checks so older cached downloads do not silently omit the new features. Render colour, height and sign passes together, including the optional detail render. Refresh changed render inputs deliberately; preserve existing expensive paintings and published state. Missing optional sign passes on legacy areas mean no signs, not a broken viewer.

Update the painter's current blanket no-text instruction to allow only the separately supplied factual signs. Final lettering must survive registration, sea harmonisation, window assembly and export without duplication. Reuse existing rendering, atomic-write and image-composition helpers; add no dependency or API key.

Changes are limited to pipeline code, focused tests and source documentation. No viewer changes are required. Do not start a full-city repaint, publish, deploy, stop a dev server or delete derived/published data.

## Verification

Use small fixtures for duplicate stops, road-centre stop positions, shelter yes/no/missing, original-script names, inactive/unnamed businesses, façade attachment, ambiguous/unmatched businesses and sign collisions. Check geometry bounds and height-pass participation. Render a small synthetic scene with Latin and Hebrew signs to verify text shaping, occlusion and tile-edge continuity. Check deterministic lettering composition for preview and final painting paths without calling image generation. Run relevant pipeline tests and TypeScript checks.

Before a costly real repaint, review one small area's raw render and painted test patch with the user. Data coverage depends on OSM; signs too small for the current zoom naturally lose legibility.

## Review status

The user approved physical stops and selected painted business signs over floating labels. This written technical design is ready for the brainstorming workflow's required spec review before implementation planning.

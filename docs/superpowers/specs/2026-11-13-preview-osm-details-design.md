# OSM details in the editor preview

The user chose OSM street/building details, without coordinates, and requested a local server method using already downloaded data.

Add a mouse-hover tooltip to the editor's isometric artwork preview. Show the matched building's OSM name, mapped address, building type, levels and height where present; otherwise show a street name/ref/type when the pointer is on or close to a downloaded street. Label a nearby street explicitly. Never infer an address, name or building height. Unmatched/empty pixels show no tooltip.

The client sends the preview job id, global art-pixel pointer coordinates and render sourceKey after a short hover pause. The loopback server validates provenance, reads the corresponding height-pass sample, inverts the saved camera and searches locally downloaded OSM footprints/road geometry. Building containment takes precedence over street proximity; building holes do not count as buildings. Use bounded caches and no upstream requests, API keys or new downloads. Return OSM type/id and source tags, not coordinates.

The tooltip does not intercept gestures. Hide and cancel requests on drag, zoom, leave, modal close, image/source replacement or selection changes; discard stale responses. Use plain text DOM rendering and an accessible description. Keep tile selection and painting unchanged. Older previews without reliable geometry/provenance have no tooltip rather than a guessed location.

Scope is editor/server and editor/src, plus tests/documentation. No public web changes, publishing, geometry changes or image generation. Existing raw data, jobs and artwork remain intact.

Verify height-aware roof matching, polygon holes, street distance limits, absent fields/data, stale provenance, malformed requests, cache bounds, safe text display and browser interaction with selection/drag/reload.

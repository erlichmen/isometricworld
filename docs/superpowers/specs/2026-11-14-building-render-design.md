# Finished building renders

Approved direction: warm illustrated miniature buildings, rendered directly into the existing fixed-camera map. Improve the existing six building families rather than introducing generated models or textures.

Keep real footprints, building heights, region cameras, scene tuples and publication interfaces. Add deterministic wall colour variation, façade bays fitted to each wall, framed windows with recess shading and sills, and roof parapets contained within the existing building envelope. All geometry participates in colour, height and sign-depth passes. Architectural details are illustrative, not surveyed.

Scope: `pipeline/page/renderer.ts`, one browser-render regression test, and these planning documents. No new data, dependencies, painter changes, web changes, publishing, or replacement of cached artwork. Use isolated review output for a cached Kohav Yair tile and a fixture covering all six building families.

Validation: pipeline typecheck; browser shader compilation, deterministic repeated renders, repeatability after rendering a neighbouring tile and a roof-height sample, all six styles, narrow and concave footprints; existing sign occlusion test; visual comparison at standard and detail tile resolutions.

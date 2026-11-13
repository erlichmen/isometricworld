import type { PaintStyle } from "./paint-style.ts";

export const PROMPT = `Use your image generation tool. Four images are attached:
1. input.png: an orthographic aerial render (camera tilted 45° down, no perspective) of a simple 3D model \
of {title}, built from open map data. {scale} The layout is exact; the colours are flat \
placeholders (grey = asphalt with lane markings, pale = pavement/plaza, green = grass/park, sand = beach, \
blue = water, brown dashes = rail, terracotta lines = bike paths) and the window patterns are schematic hints. \
Small 3D slides, A-frame swings and climbing frames on pale tan play surfaces mark mapped playgrounds. These are schematic equipment models, not surveyed installations.
Small blue stop signs and, only where mapped, roofs on supports with benches mark passenger bus stops. These are schematic models, not surveyed street furniture. Cream boards attached to ground-floor façades mark mapped businesses; their exact names are restored separately after painting.
Tree colours are schematic; observed vegetation takes precedence over suggested local character and illustrative species examples.
2. height.png: the height map from the SAME camera, pixel-aligned with image 1. Black = ground \
(streets, squares, sea), grey→white = buildings, trees and playground equipment, brighter = taller. Use it to find exact \
building footprints, edges and heights; open black areas are unbuilt ground, including playgrounds. Use image 1 to distinguish their uses; do not fill them with trees.
3. style.png: the STYLE REFERENCE.
4. trees.png: illustrative tree shapes in the same style; it is not evidence of local species.

Redraw image 1 as detailed isometric pixel-art-style city illustration in EXACTLY the illustration style of image 3. \
Use the city-specific guidance below for building character, facade details, windows, balconies and roof forms, including pitched tiled roofs when specified. \
Generic render roofs and facade patterns are placeholders, not architectural requirements. Use saturated but natural colours, realistic varied trees \
drawn with the illustrative detail of image 4 seen from above (palms as star-shaped frond crowns with a visible trunk), smooth grey asphalt with lane markings, clean pavements, soft even daylight, light ambient \
occlusion, no long shadows, no haze, no photographic noise.

Use images 1 and 2 for the fixed map layout and building massing; use city-specific guidance for architectural appearance:
- Same orthographic camera, framing and scale: the output overlays image 1 pixel-for-pixel.
- Every building keeps its exact footprint, position and relative scale and height. Observed facts take priority. City-specific guidance may replace placeholder roof forms and facade details, and guide materials, colours and vegetation appearance. Suggested local character is unverified artistic guidance. Without observations or suggestions, keep details neutral. Tall towers stay tall. \
Do not add, remove, merge or move buildings or trees; do not invent trees over open streets.
- Streets, squares, parks, beach and sea stay exactly where they are; give them real texture \
(neutral paving, crosswalks at junctions, grass, sand, water ripples, parked cars along kerbs only, \
no cars in the driving lanes).
- Rendered playground equipment must remain recognisable slides, swings or climbing frames in the same positions and scale, with clear play space around it. Repaint the 3D equipment in the shared illustration style; equipment is illustrative, not surveyed. Do not turn playgrounds into empty paving, parking, buildings or dense vegetation, or add equipment outside mapped playgrounds.
- Preserve rendered bus-stop signs, shelters and benches in the same positions and scale. Do not add shelters where only a pole is rendered. Preserve the business signboards on their original façades, as blank cream boards; exact original-script lettering will be restored after painting. Do not invent business names, logos or extra storefronts.
- Layering is exactly as in image 1: where a road bridge crosses rail tracks, a river or another road, the \
bridge deck is continuous and on top, and whatever passes underneath is hidden beneath it — never draw \
rails or lane markings across a bridge deck.
- Image 3 is only for style. Do not copy its buildings, layout or architecture.
CITY-SPECIFIC OBSERVED AND USER-REVIEWED GUIDANCE:\n{architecture}
SUGGESTED LOCAL CHARACTER (unverified; subordinate to observations and fixed map layout):\n{suggestions}
AREA GEOMETRY CONSTRAINTS (preserve the fixed map layout, camera and output rules above; generic roof forms may be replaced by city-specific guidance):\n{constraints}\n\n{continuation}Output: one square 1024x1024 image, no text, no labels, no border, no vignette.

When done, copy the final PNG to {out} and reply only with that path.
`;

export function paintPrompt(title: string, out: string, style?: PaintStyle, continuation = "", scale = "~256 m across.") {
  const fields: Record<string, string> = { title, out, scale, continuation,
    architecture: style?.instructions ?? "Use neutral building surfaces and vegetation. Do not assume a city, roof material or architectural tradition.",
    suggestions: style?.suggestedCharacter || 'None supplied; do not invent local architectural traditions.',
    constraints: style?.geometryConstraints?.join('\n') || 'Preserve every rendered footprint, relative building scale and height, road and vegetation position.' };
  return PROMPT.replace(/\{(title|out|scale|architecture|suggestions|constraints|continuation)\}/g, (_, key: string) => fields[key]);
}

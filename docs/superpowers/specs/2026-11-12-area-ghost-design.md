# Area generation ghost

The saved area bbox remains the user's requested coverage. Derive a screen-aligned rectangle around its projected corners, add the existing export fade width, and round outward to full render tiles. Show the inverse-projected rectangle as a faint, non-editable ghost in the geographic editor, updating it when the area or camera changes.

Fetch source data for the ghost's geographic bounds, including a camera-direction allowance for buildings up to 600 m tall. Ground generation uses the same bounds. Render and paint the complete rectangle; export fades only within its outer margin so the selected area stays opaque. Keep region origins, headings, area configuration, existing paintings and published state intact.

Record generated bounds in new render manifests and raw-cache provenance. Refresh insufficient raw caches and rerender old raw tiles when upgrading coverage. Legacy manifests retain their original export outline until rebuilt. Rebuilding costs more render/paint work; do not run expensive generation or publishing as part of implementation.

Verify projection round trips, all selected edges inside the opaque margin, tile coverage including tiny areas and negative coordinates, new-region camera definitions, and live editor ghost updates without modifying saved bounds.

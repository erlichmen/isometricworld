# Area classification and quick paintings

Approved in chat: classify an area's local architecture and vegetation before
painting, expose editable saved instructions, offer a quick whole-area draft,
a full-detail representative style test and the final tile painting.

Use only existing open raw data and rendered geometry. Classification combines
bounded OSM tag statistics with a raw overview; do not invent roof materials or
species from placeholder render colours. Save evidence and explicit unknowns.
Keep house illustration style separate from local architecture. Never force
Tel Aviv architecture on other areas. Geometry remains authoritative.

Reuse Codex CLI with ChatGPT login, durable jobs, SSE, global lock and provenance
checks. No API key or new provider. Draft means one downscaled overview, not a
guaranteed lower-quality model setting. Test means one representative crop.
Draft/test output stays in the job directory. Styled final windows/tiles use an
instructions hash namespace so previous paintings are preserved and styles do
not contaminate each other's seam references. User explicitly stopped the old
paint process; preserve its artifacts and do not auto-resume it.

Classify automatically when a valid saved profile is absent. Explicit Analyze
style reclassifies; user can save revised instructions under the same build lock.
Copy instructions into each job for deterministic retry. Show profile evidence,
unknowns, selected mode, counts/logs and preview labels. Preserve credits.

Test with fake Codex and fixture pipelines. Do not start a whole-area paint run.

## Approved local-character refinement

Separate observed guidance/evidence from suggested local character (explicitly
unverified model knowledge based on the named place) and geometry constraints.
Suggestions may guide materials, palette and vegetation appearance, but never
change footprints, silhouettes, heights, roads or planting positions. No external
imagery or new sources. New classifications include all three sections; saved
legacy profiles remain readable. Suggestions are editable separately and affect
the final paint namespace so they cannot reuse another style's seam references.

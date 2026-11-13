# Editor AI painting

Approved in chat: add an explicit Paint preview action after a raw preview exists.
Reuse the Codex CLI painter, saved windows, geometry checks and ring assembly.
Show durable window counts and logs through the existing SSE build stream.
Display assembled painted tiles over raw tiles; refresh without resetting pan/zoom.
Keep previews readable during painting and after failure. Retry resumes existing work.
Use the existing global pipeline/configuration lock and revision/manifest checks.
Keep required source credits and Painted with AI visible. No publish/deploy action.
Painting needs the user's existing Codex ChatGPT login and can take hours.

Validation: fixture pipeline tests for incremental images, counts, reload/retry,
locking and protected files; API validation; browser smoke test for controls,
live image replacement and viewport preservation. Do not launch a real paint run.

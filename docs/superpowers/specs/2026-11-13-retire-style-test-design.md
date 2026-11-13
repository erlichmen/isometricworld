# Retire standalone Style test

Approved in chat: remove Style test from both editor menus and new-job creation, while preserving old saved results. Selecting one tile replaces the old central-tile action.

The remaining creation modes are Quick draft, Selected tiles and Final. Reject new `test` jobs in the editor API/BuildManager and in the paint-preview CLI. Keep the saved BuildJob `test` discriminator, old worker/read paths and mixed-preview framing support so stored artwork remains readable. Opening a legacy job selects `tiles` as the next action and still labels its existing preview accurately.

Keep preparePaintInput's internal single-tile framing: both selected painting and classification use it. Do not delete or regenerate paintings, modify public web files, or publish anything. Update current documentation and tests; historical design documents remain historical.

Verify rejected creation without image generation, old result reading/mixing, remaining painting modes, editor typecheck/build and the browser smoke flow with fake painting services.

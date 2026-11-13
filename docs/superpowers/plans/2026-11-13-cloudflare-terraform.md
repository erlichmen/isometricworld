# Cloudflare Terraform Implementation Plan

**Goal:** Manage the existing R2 bucket, Worker identity and $1/$5 budget alerts without taking over region/application deployments.

**Architecture:** Native Cloudflare resources for bucket/Worker, REST resources for account-wide dollar alerts, local state and explicit import; keep credentials ephemeral. Execute inline; this is one small infrastructure integration.

**Tech Stack:** Terraform>=1.11, cloudflare/cloudflare5.29.0, magodo/restful0.25.2, existing Node/tsx and node:test for the local API fixture.

## Constraints

- No deployment, region publishing, paid-plan changes, data/object deletes or lifecycle expiration.
- Import existing infrastructure; bucket/Worker prevent_destroy. Wrangler owns scripts/bindings/versions.
- Ignore state/plan/tfvars/credentials; commit provider lock. Alerts notify, never claim a spending cap.
- Budget thresholds default1,5 USD and recipient is configurable. Budget API body uses billing_budget_alert and total_spend_dollars, not product-usage limits.

## Steps

- [x] Add infra versions/providers/variables/bucket/Worker/budget resources and outputs. Use API envelope-aware REST reads and writes; validate identifiers, positive distinct thresholds and email addresses.
- [x] Initialize pinned providers; inspect actual installed schema and validate before relying on docs. Commit lock hashes. Native resource ownership must exclude script versions and bindings.
- [x] Add mock native-provider tests for bucket protection, Worker identity-only settings and budget bodies. Exercise actual REST provider via local HTTP fixture, including id extraction, repeat plan/no duplicates, updates and out-of-band state refresh behavior.
- [x] Add minimal infra CLI wiring to load root.env/account/token privately and expose init/plan/apply/import; keep test commands separate. Preserve interactive Terraform approval unless applying an explicitly reviewed saved plan. Protect bucket/Worker with prevent_destroy and do not execute destructive/out-of-scope plans. Avoid an unnecessary deployment abstraction.
- [x] Inspect live existing bucket/Worker/alerts read-only; import existing IDs when credentials allow. If auth scope is insufficient, complete offline checks and report exact required API-token permissions without printing or requesting secrets in chat.
- [x] Document ownership, state backup, first import and budget limits; update gitignore/env example and root instructions.
- [x] Review diff, run format/validate/focused checks, commit changes and report actual applied versus local-only state.

## Progress

- User approved Terraform plus budget alerts. Registry verified5.29.0; its installed notification schema lacks total_spend_dollars. Pinned magodo/restful0.25.2 supports Cloudflare result selectors and drift detection.
- Infrastructure files, native bucket import, Worker identity-only lifecycle, ephemeral-token CLI, ignored local recipient settings, pinned lock, docs and tests implemented.
- Terraform validate passes; three mock Terraform plans pass. Two Node tests pass, including actual REST-provider create/update/drift repair/repeat-plan/delete against localhost and token exclusion from state and saved plans. Infra TypeScript check passes.
- Initial read-only checks confirmed the existing Standard bucket and no Worker identity; Wrangler OAuth lacked alerting permissions and was rejected by the native provider's token format validation. User supplied a scoped API token in ignored root.env.
- Reviewed live plan: one existing bucket import, three creates (Worker identity and $1/$5 alerts), no changes or deletions. Existing auto-created $10 budget alert retained. Applied exactly the saved plan successfully: 1 imported, 3 added, 0 changed, 0 destroyed.
- Read-back verified both alerts are enabled with configured thresholds/recipient and the $10 alert is unchanged. Actual token is absent from local Terraform state and saved-plan JSON. A subsequent live plan exited0 with No changes.
- Complete. Terraform state remains local and ignored; back it up privately. No application code deployed, region uploaded, paid-plan change, data deletion or hard spending cap configured.

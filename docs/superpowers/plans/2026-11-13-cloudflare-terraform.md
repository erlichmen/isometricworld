# Cloudflare Terraform Implementation Plan

**Goal:** Manage the existing R2 bucket, Worker identity and $1/$5 budget alerts without taking over region/application deployments.

**Architecture:** Native Cloudflare resources for bucket/Worker, REST resources for account-wide dollar alerts, local state and explicit import; keep credentials ephemeral. Execute inline; this is one small infrastructure integration.

**Tech Stack:** Terraform>=1.10, cloudflare/cloudflare5.29.0, Mastercard/restapi3.0.0, existing Node/tsx and node:test for the local API fixture.

## Constraints

- No deployment, region publishing, paid-plan changes, data/object deletes or lifecycle expiration.
- Import existing infrastructure; bucket/Worker prevent_destroy. Wrangler owns scripts/bindings/versions.
- Ignore state/plan/tfvars/credentials; commit provider lock. Alerts notify, never claim a spending cap.
- Budget thresholds default1,5 USD and recipient is configurable. Budget API body uses billing_budget_alert and total_spend_dollars, not product-usage limits.

## Steps

- [ ] Add infra versions/providers/variables/bucket/Worker/budget resources and outputs. Use API envelope-aware REST reads and writes; validate identifiers, positive distinct thresholds and email addresses.
- [ ] Initialize pinned providers; inspect actual installed schema and validate before relying on docs. Commit lock hashes. Native resource ownership must exclude script versions and bindings.
- [ ] Add mock native-provider tests for bucket protection, Worker identity-only settings and budget bodies. Exercise actual REST provider via local HTTP fixture, including id extraction, repeat plan/no duplicates, updates and out-of-band state refresh behavior.
- [ ] Add minimal infra CLI wiring to load root.env/account/token privately, expose init/plan/apply/import/test, and preserve interactive Terraform approval unless applying an explicitly reviewed saved plan. Refuse destructive/out-of-scope plans. Avoid an unnecessary deployment abstraction.
- [ ] Inspect live existing bucket/Worker/alerts read-only; import existing IDs when credentials allow. If auth scope is insufficient, complete offline checks and report exact required API-token permissions without printing or requesting secrets in chat.
- [ ] Document ownership, state backup, first import and budget limits; update gitignore/env example and root instructions.
- [ ] Review diff, run format/validate/focused checks, commit changes and report actual applied versus local-only state.

## Progress

- User approved Terraform plus budget alerts. Registry verified5.29.0; its notification schema lacks total_spend_dollars. Generic REST fallback chosen; implementation pending.

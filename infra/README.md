# Cloudflare infrastructure

Terraform owns the `isometricworldtiles` bucket, the `isometricworld` Worker identity, and account-wide
budget email alerts. Wrangler owns the Worker's code, assets, bindings and deployments. The region
publisher owns release objects and activation pointers. Running Terraform does not deploy the site
or upload a region. There are no object expiration rules or paid-plan resources.
Worker runtime settings are explicitly ignored by Terraform so future Wrangler deploys do not
cause Terraform to reset logging, tags, subdomains or preview settings.

The existing bucket is adopted through `imports.tf`; Terraform must read it rather than recreate it.
Both the bucket and Worker have `prevent_destroy`. For a completely new account where the bucket does
not exist, remove the import block before creating infrastructure. Do not remove these protections
or use a bucket-wide destroy command to clean releases.
The imported bucket's existing physical location is retained.

## Authentication and variables

Terraform 1.11+ is required for ephemeral values and the REST provider's write-only schema.
Provider versions and hashes are pinned in `.terraform.lock.hcl`.

Create a [Cloudflare custom API token](https://dash.cloudflare.com/profile/api-tokens) scoped to this
account, with **Workers R2 Storage → Edit**, **Workers → Admin**, and **Notifications → Edit**.
The newer Workers Admin role is needed to create the Worker; Workers Editor only updates existing
Workers. **Workers Scripts (Legacy) → Edit** also remains supported as an alternative. Scope these
permissions to this account; this does not require an account-wide administrator role.
Set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the root `.env`.
Wrangler OAuth is sufficient for the publisher but its token format is not accepted by the native
Terraform provider; it also lacks notification-policy permissions.

Copy `infra.tfvars.example` to `local.auto.tfvars` and set the recipient addresses. This checkout
already has a local ignored `local.auto.tfvars.json` for the verified account owner's email and $1/$5
thresholds; edit that file instead of creating a second conflicting variables file. Never put tokens
in tfvars. `npm run infra` loads the root `.env`, passes the token as an ephemeral sensitive provider
variable, and disables Terraform debug logging. `TF_VAR_api_token` is supported for CI. Credentials
are not stored in plans/state; state still contains email addresses and resource IDs and is private.

## First plan and apply

```sh
npm run infra -- init
npm run infra -- validate
npm run infra -- plan -out=changes.tfplan
npm run infra -- apply changes.tfplan
```

Read the plan before applying. Expected first setup: import the existing bucket, create the Worker
identity if absent, and create two budget alerts. No resource should be destroyed, no Worker version
should be uploaded, and no binding should change. A saved plan is applied without another Terraform
prompt; keep it local and apply only the plan you reviewed. Without a saved plan, `apply` asks first.

If a Worker named `isometricworld` already exists, find its immutable Worker ID using the
Workers API/dashboard and import it before applying:

```sh
npm run infra -- import cloudflare_worker.viewer '<account_id>/<worker_id>'
```

Before creating alerts in another checkout/account, inspect existing notification policies. If a
matching budget alert already exists, import it instead of creating a duplicate. Example for $1:

```sh
npm run infra -- import 'restful_resource.budget["1"]' '{"id":"/accounts/<account_id>/alerting/v3/policies/<policy_id>","path":"/accounts/<account_id>/alerting/v3/policies","read_selector":"result","body":{"name":null,"description":null,"alert_type":null,"enabled":null,"mechanisms":null,"filters":null}}'
```

Terraform state is local under `infra/terraform.tfstate` and ignored by git. **Back it up privately.**
Use one checkout to apply infrastructure. Do not keep separate writable state files for the same
account/resources. A future shared remote backend is separate from the map-data bucket.

## Budget behavior

Defaults: $1 and $5 in **account-wide usage spending**, emailed to configured recipients. These
alerts cover usage across products; they are not a per-site budget, do not include recurring plan
fees, and do not stop R2 charges. Cloudflare processes alerts with delay. No spending-block policy,
automatic shutdown, paid Worker subscription or hard R2 spending cap is configured.

Cloudflare provider 5.29.0 does not expose `filters.total_spend_dollars`. The pinned
`magodo/restful` provider calls the documented Alerting API with `billing_budget_alert`. Response
selectors unwrap Cloudflare's `result` envelope; full policy reads detect drift, including alerts
disabled outside Terraform. Alerts remain tracked resources that can be updated/imported/deleted
normally. Switch to the native Cloudflare notification resource when it supports the dollar filter,
using imports to preserve policy IDs.

Sources: [Cloudflare infrastructure ownership](https://developers.cloudflare.com/workers/platform/infrastructure-as-code/),
[budget alert API](https://developers.cloudflare.com/api/resources/alerting/subresources/policies/methods/create/),
[budget behavior](https://developers.cloudflare.com/billing/manage/budget-alerts/),
[REST resource selectors/imports](https://registry.terraform.io/providers/magodo/restful/0.25.2/docs/resources/resource).

## Checks without Cloudflare changes

```sh
npm run infra -- fmt -check -recursive
npm run infra -- validate
terraform -chdir=infra test
npm run test:infra
node_modules/.bin/tsc --noEmit -p infra
```

Terraform tests mock both providers. The Node integration test uses the actual REST provider only
against a loopback HTTP fixture, testing envelopes, repeat plans, recipient updates, drift repair,
secret exclusion from state and deletion of fixture alerts. No live billing changes occur in tests.

provider "cloudflare" {
  api_token = var.api_token
}

provider "restful" {
  base_url = "https://api.cloudflare.com/client/v4"
  security = { http = { token = { token = var.api_token } } }
}

resource "cloudflare_r2_bucket" "tiles" {
  account_id    = var.account_id
  name          = "isometricworldtiles"
  jurisdiction  = "default"
  storage_class = "Standard"
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [location]
  }
}

// Wrangler manages versions, assets and bindings; Terraform manages only the identity.
resource "cloudflare_worker" "viewer" {
  account_id = var.account_id
  name       = "isometricworld"
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [logpush, observability, previews_base_config, subdomain, tags, tail_consumers]
  }
}

// Cloudflare provider 5.29 lacks the dollar-budget filter; use the public Alerting API.
resource "restful_resource" "budget" {
  for_each = toset([for amount in var.budget_thresholds_usd : tostring(amount)])
  path     = "/accounts/${var.account_id}/alerting/v3/policies"
  body = {
    name        = "Isometric World: ${each.key} USD usage alert"
    description = "Account-wide usage spending notification; does not cap charges. Managed by Terraform."
    alert_type  = "billing_budget_alert"
    enabled     = true
    mechanisms  = { email = [for email in sort(tolist(var.budget_alert_emails)) : { id = email }] }
    filters     = { total_spend_dollars = [each.key] }
  }
  create_selector = "result"
  read_path       = "$(path)/$(body.id)"
  read_selector   = "result"
}

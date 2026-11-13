mock_provider "cloudflare" {}
mock_provider "restful" {}

override_resource {
  target = cloudflare_r2_bucket.tiles
  values = {
    id            = "isometricworldtiles"
    account_id    = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    name          = "isometricworldtiles"
    jurisdiction  = "default"
    storage_class = "Standard"
    location      = "weur"
  }
}

variables {
  account_id          = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  api_token           = "fixture_token"
  budget_alert_emails = ["owner@example.com"]
}

run "infrastructure_and_dollar_alerts" {
  command = plan
  assert {
    condition     = cloudflare_r2_bucket.tiles.name == "isometricworldtiles" && cloudflare_r2_bucket.tiles.storage_class == "Standard" && cloudflare_r2_bucket.tiles.location == "weur"
    error_message = "Use the existing Standard tile bucket."
  }
  assert {
    condition     = cloudflare_worker.viewer.name == "isometricworld"
    error_message = "Use the shared viewer identity."
  }
  assert {
    condition     = length(restful_resource.budget) == 2 && restful_resource.budget["1"].body.filters.total_spend_dollars[0] == "1" && restful_resource.budget["5"].body.alert_type == "billing_budget_alert"
    error_message = "Default alerts must use dollar thresholds of 1 and 5."
  }
}

run "reject_nonpositive_budget" {
  command = plan
  variables { budget_thresholds_usd = [0] }
  expect_failures = [var.budget_thresholds_usd]
}

run "reject_missing_recipient" {
  command = plan
  variables { budget_alert_emails = [] }
  expect_failures = [var.budget_alert_emails]
}

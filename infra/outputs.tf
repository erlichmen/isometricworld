output "bucket_name" {
  value = cloudflare_r2_bucket.tiles.name
}

output "worker_name" {
  value = cloudflare_worker.viewer.name
}

output "budget_alert_ids" {
  value = { for threshold, alert in restful_resource.budget : threshold => alert.id }
}

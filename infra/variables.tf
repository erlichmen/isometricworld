variable "account_id" {
  type        = string
  description = "Cloudflare account that owns the bucket and Worker."
  validation {
    condition     = can(regex("^[a-f0-9]{32}$", var.account_id))
    error_message = "Use a 32-character lowercase hexadecimal Cloudflare account ID."
  }
}

variable "api_token" {
  type        = string
  sensitive   = true
  ephemeral   = true
  description = "API token supplied through TF_VAR_api_token, never a tfvars file."
}

variable "budget_alert_emails" {
  type        = set(string)
  description = "Recipients of account-wide spending alerts."
  validation {
    condition     = length(var.budget_alert_emails) > 0 && alltrue([for email in var.budget_alert_emails : can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", email))])
    error_message = "Provide at least one email address."
  }
}

variable "budget_thresholds_usd" {
  type        = set(number)
  default     = [1, 5]
  description = "Positive account-wide usage spending thresholds in US dollars; alerts only."
  validation {
    condition     = length(var.budget_thresholds_usd) > 0 && alltrue([for amount in var.budget_thresholds_usd : amount > 0 && floor(amount * 100) == amount * 100])
    error_message = "Use positive dollar amounts with at most two decimal places."
  }
}

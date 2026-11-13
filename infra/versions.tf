terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.29.0"
    }
    restful = {
      source  = "magodo/restful"
      version = "0.25.2"
    }
  }
}

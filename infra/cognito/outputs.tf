output "cognito_user_pool_id" {
  description = "Cognito user pool id (server env COGNITO_USER_POOL_ID)."
  value       = aws_cognito_user_pool.main.id
}

output "cognito_client_id" {
  description = "Cognito app client id (server env COGNITO_CLIENT_ID)."
  value       = aws_cognito_user_pool_client.app.id
}

output "cognito_client_secret" {
  description = "Cognito app client secret (server only)."
  value       = aws_cognito_user_pool_client.app.client_secret
  sensitive   = true
}

output "cognito_domain" {
  description = "Cognito hosted UI / managed login hostname."
  value       = "${aws_cognito_user_pool_domain.main.domain}.auth.${var.aws_region}.amazoncognito.com"
}

output "cognito_redirect_uri" {
  description = "Production OAuth callback URL, if production_app_url is set."
  value       = local.production_app_url != "" ? "${local.production_app_url}/auth/callback" : "http://localhost:8788/auth/callback"
}

output "cognito_passkey_rp_id" {
  description = "WebAuthn relying party ID configured on the user pool."
  value       = local.cognito_passkey_rp_id
}

output "cognito_google_idp_redirect" {
  description = "Redirect URI to register on the Google OAuth client and Apple Services ID."
  value       = "https://${aws_cognito_user_pool_domain.main.domain}.auth.${var.aws_region}.amazoncognito.com/oauth2/idpresponse"
}

output "cognito_google_enabled" {
  description = "Whether Google federation is configured in Terraform."
  value       = nonsensitive(local.cognito_google_enabled)
}

output "cognito_apple_enabled" {
  description = "Whether Apple federation is configured in Terraform."
  value       = nonsensitive(local.cognito_apple_enabled)
}

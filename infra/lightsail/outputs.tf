output "service_name" {
  description = "Lightsail container service name."
  value       = aws_lightsail_container_service.app.name
}

output "service_url" {
  description = "Default HTTPS URL for the service (use as Strava callback host)."
  value       = local.service_url
}

output "service_state" {
  description = "Current Lightsail service state."
  value       = aws_lightsail_container_service.app.state
}

output "deployment_version" {
  description = "Active deployment version, if any."
  value       = try(aws_lightsail_container_service_deployment_version.app[0].version, null)
}

output "strava_callback_domain" {
  description = "Hostname to paste into Strava Authorization Callback Domain."
  value       = replace(local.service_url, "https://", "")
}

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
  description = "OAuth callback URL registered on the Cognito app client."
  value       = "${local.service_url}/auth/callback"
}

output "cognito_passkey_rp_id" {
  description = "WebAuthn relying party ID configured on the user pool."
  value       = local.cognito_passkey_rp_id
}

output "cognito_google_idp_redirect" {
  description = "Redirect URI to register on the Google OAuth client."
  value       = "https://${aws_cognito_user_pool_domain.main.domain}.auth.${var.aws_region}.amazoncognito.com/oauth2/idpresponse"
}

output "cognito_google_enabled" {
  description = "Whether Google federation is configured in Terraform."
  value       = local.cognito_google_enabled
}

output "cognito_apple_enabled" {
  description = "Whether Apple federation is configured in Terraform."
  value       = local.cognito_apple_enabled
}

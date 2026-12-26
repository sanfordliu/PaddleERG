variable "aws_region" {
  type        = string
  description = "AWS region for the Lightsail container service."
  default     = "us-east-1"
}

variable "service_name" {
  type        = string
  description = "Lightsail container service name (appears in the default HTTPS URL)."
  default     = "paddleerg"
}

variable "power" {
  type        = string
  description = "Lightsail container power (nano is smallest)."
  default     = "nano"
}

variable "scale" {
  type        = number
  description = "Number of container nodes."
  default     = 1
}

variable "container_image" {
  type        = string
  description = "Lightsail image name from push-container-image (e.g. :paddleerg.app.1). Empty skips deployment."
  default     = ""
}

variable "strava_client_id" {
  type        = string
  description = "Strava OAuth client id."
  sensitive   = true
  default     = ""
}

variable "strava_client_secret" {
  type        = string
  description = "Strava OAuth client secret (server only)."
  sensitive   = true
  default     = ""
}

variable "container_port" {
  type        = number
  description = "HTTP port the container listens on."
  default     = 8080
}

variable "cognito_user_pool_name" {
  type        = string
  description = "Cognito user pool name."
  default     = "paddleerg"
}

variable "cognito_domain_prefix" {
  type        = string
  description = "Globally unique Cognito hosted-domain prefix (no amazoncognito.com suffix)."
  default     = "paddleerg"
}

variable "cognito_passkey_rp_id" {
  type        = string
  description = "WebAuthn relying party ID. Empty uses the Lightsail hostname. Use localhost for local web passkeys."
  default     = ""
}

variable "cognito_extra_callback_urls" {
  type        = list(string)
  description = "Additional Cognito OAuth callback URLs."
  default     = []
}

variable "cognito_extra_logout_urls" {
  type        = list(string)
  description = "Additional Cognito logout URLs."
  default     = []
}

variable "google_client_id" {
  type        = string
  description = "Google OAuth client id for Cognito federation. Leave empty to skip Google."
  sensitive   = true
  default     = ""
}

variable "google_client_secret" {
  type        = string
  description = "Google OAuth client secret for Cognito federation. Leave empty to skip Google."
  sensitive   = true
  default     = ""
}

variable "apple_services_id" {
  type        = string
  description = "Apple Services ID used as the Cognito Sign in with Apple client id."
  sensitive   = true
  default     = ""
}

variable "apple_team_id" {
  type        = string
  description = "Apple Developer Team ID."
  sensitive   = true
  default     = ""
}

variable "apple_key_id" {
  type        = string
  description = "Apple Sign in with Apple key id."
  sensitive   = true
  default     = ""
}

variable "apple_private_key" {
  type        = string
  description = "Apple Sign in with Apple .p8 private key contents."
  sensitive   = true
  default     = ""
}

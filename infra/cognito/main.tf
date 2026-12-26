locals {
  production_app_url = trimsuffix(var.production_app_url, "/")
  production_host = replace(
    replace(local.production_app_url, "https://", ""),
    "http://",
    "",
  )
  cognito_callback_urls = distinct(concat(
    ["http://localhost:8788/auth/callback"],
    local.production_app_url != "" ? ["${local.production_app_url}/auth/callback"] : [],
    var.cognito_extra_callback_urls,
  ))
  cognito_logout_urls = distinct(concat(
    ["http://localhost:8081"],
    local.production_app_url != "" ? [local.production_app_url] : [],
    var.cognito_extra_logout_urls,
  ))
  cognito_passkey_rp_id = (
    var.cognito_passkey_rp_id != ""
    ? var.cognito_passkey_rp_id
    : local.production_host != "" ? local.production_host : "localhost"
  )
  cognito_google_enabled = var.google_client_id != "" && var.google_client_secret != ""
  cognito_apple_enabled = (
    var.apple_services_id != "" &&
    var.apple_team_id != "" &&
    var.apple_key_id != "" &&
    var.apple_private_key != ""
  )
  cognito_identity_providers = concat(
    ["COGNITO"],
    local.cognito_google_enabled ? ["Google"] : [],
    local.cognito_apple_enabled ? ["SignInWithApple"] : [],
  )
}

resource "aws_cognito_user_pool" "main" {
  name                = var.cognito_user_pool_name
  username_attributes = ["email"]
  user_pool_tier      = "ESSENTIALS"
  mfa_configuration   = "OFF"

  auto_verified_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  password_policy {
    minimum_length    = 8
    require_lowercase = true
    require_uppercase = true
    require_numbers   = true
    require_symbols   = false
  }

  sign_in_policy {
    allowed_first_auth_factors = ["PASSWORD", "EMAIL_OTP", "WEB_AUTHN"]
  }

  web_authn_configuration {
    relying_party_id  = local.cognito_passkey_rp_id
    user_verification = "preferred"
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  tags = {
    app = "paddleerg"
  }
}

resource "aws_cognito_user_pool_domain" "main" {
  domain                = var.cognito_domain_prefix
  user_pool_id          = aws_cognito_user_pool.main.id
  managed_login_version = 2
}

resource "aws_cognito_identity_provider" "google" {
  count = local.cognito_google_enabled ? 1 : 0

  user_pool_id  = aws_cognito_user_pool.main.id
  provider_name = "Google"
  provider_type = "Google"

  provider_details = {
    authorize_scopes = "profile email openid"
    client_id        = var.google_client_id
    client_secret    = var.google_client_secret
  }

  attribute_mapping = {
    email          = "email"
    email_verified = "email_verified"
    username       = "sub"
  }
}

resource "aws_cognito_identity_provider" "apple" {
  count = local.cognito_apple_enabled ? 1 : 0

  user_pool_id  = aws_cognito_user_pool.main.id
  provider_name = "SignInWithApple"
  provider_type = "SignInWithApple"

  provider_details = {
    authorize_scopes = "email name"
    client_id        = var.apple_services_id
    team_id          = var.apple_team_id
    key_id           = var.apple_key_id
    private_key      = var.apple_private_key
  }

  attribute_mapping = {
    email    = "email"
    username = "sub"
  }
}

resource "aws_cognito_user_pool_client" "app" {
  name         = "${var.cognito_user_pool_name}-app"
  user_pool_id = aws_cognito_user_pool.main.id

  generate_secret                      = true
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes = [
    "openid",
    "email",
    "profile",
    "aws.cognito.signin.user.admin",
  ]
  callback_urls                = local.cognito_callback_urls
  logout_urls                  = local.cognito_logout_urls
  supported_identity_providers = local.cognito_identity_providers
  explicit_auth_flows = [
    "ALLOW_USER_AUTH",
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]
  auth_session_validity = 15

  depends_on = [
    aws_cognito_identity_provider.google,
    aws_cognito_identity_provider.apple,
    aws_cognito_user_pool_domain.main,
  ]
}

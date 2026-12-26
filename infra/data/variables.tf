variable "aws_region" {
  type        = string
  description = "AWS region for the account data table."
  default     = "us-east-1"
}

variable "service_principal_arn" {
  type        = string
  description = "Exact principalArn of the Lightsail container service. Empty creates the table without a role."
  default     = ""

  validation {
    condition     = var.service_principal_arn == "" || can(regex("^arn:aws:iam::[0-9]{12}:role/[^*]+$", var.service_principal_arn))
    error_message = "Use the full role ARN from the Lightsail service, with no wildcard."
  }
}

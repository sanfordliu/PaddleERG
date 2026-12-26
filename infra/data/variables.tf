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

variable "max_read_request_units" {
  type        = number
  description = "On-demand read cap for paddleerg-data. Default matches the planned production maximum after the smaller-batch server change is deployed."
  default     = 50

  validation {
    condition     = var.max_read_request_units >= 1
    error_message = "DynamoDB requires at least one read request unit per second."
  }
}

variable "max_write_request_units" {
  type        = number
  description = "On-demand write cap for paddleerg-data. Default matches the planned production maximum after the smaller-batch server change is deployed."
  default     = 50

  validation {
    condition     = var.max_write_request_units >= 1
    error_message = "DynamoDB requires at least one write request unit per second."
  }
}

variable "budget_alert_email" {
  type        = string
  description = "Email address for the monthly DynamoDB cost budget alert. Leave empty to skip creating the budget."
  default     = ""
  sensitive   = true
}

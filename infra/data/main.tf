locals {
  table_name = "paddleerg-data"
}

data "aws_caller_identity" "current" {}

# Keys are described in server/src/account/store.ts. The index can only be created with the table.
resource "aws_dynamodb_table" "data" {
  name                        = local.table_name
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "pk"
  range_key                   = "sk"
  deletion_protection_enabled = true

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  attribute {
    name = "listKey"
    type = "S"
  }

  local_secondary_index {
    name            = "byListKey"
    range_key       = "listKey"
    projection_type = "ALL"
  }

  tags = {
    app = "paddleerg"
  }

  # Limits what a bug or abuse can cost. See data-setup.md for safe caps with the current server.
  on_demand_throughput {
    max_read_request_units  = var.max_read_request_units
    max_write_request_units = var.max_write_request_units
  }

  # With no key ARN this uses the AWS-managed key, aws/dynamodb.
  server_side_encryption {
    enabled = true
  }

  point_in_time_recovery {
    enabled = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

# The server assumes this role, so no AWS key is stored in the container.
resource "aws_iam_role" "server" {
  count = var.service_principal_arn == "" ? 0 : 1

  name                 = "paddleerg-data"
  description          = "Lets the PaddleERG server read and write account data"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { AWS = var.service_principal_arn }
    }]
  })
}

# An administrator creates this policy from access-policy.json. The setup user cannot edit it, so
# it cannot give the role anything more.
resource "aws_iam_role_policy_attachment" "server" {
  count = length(aws_iam_role.server)

  role       = aws_iam_role.server[0].name
  policy_arn = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:policy/paddleerg-data-access"
}

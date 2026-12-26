output "data_table_name" {
  description = "GitHub variable DATA_TABLE_NAME."
  value       = aws_dynamodb_table.data.name
}

output "data_role_arn" {
  description = "GitHub variable DATA_ROLE_ARN. Null until service_principal_arn is set."
  value       = one(aws_iam_role.server[*].arn)
}

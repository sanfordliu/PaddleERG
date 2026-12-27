# Account storage setup

Saved workouts and other account data live in one DynamoDB table, `paddleerg-data`, in the paddleerg AWS account `865389332728`. This Terraform root creates that table and the role the server uses to reach it. It cannot read or change Lightsail or Cognito.

Until these steps are done, `GET /api/config` returns `{"storage": false}` and the rest of the app and the deploy work as before.

## What protects the data

- **Owner.** Every item is stored under the user ID in a verified Cognito access token. The server never takes a user ID from the request.
- **Encryption.** DynamoDB encrypts the table and its backups with the AWS-managed key `aws/dynamodb`. Traffic to it uses TLS.
- **Recovery.** Point-in-time recovery can restore the table to any second in the last 35 days. Data a user deletes also stays in those backups for up to 35 days.
- **Accidents.** Deletion protection and Terraform's `prevent_destroy` both have to be turned off before the table can be deleted.
- **Access.** The server's role can read and write items in this one table. It cannot scan it, change it or use anything else in the account.
- **Cost.** On-demand maximum throughput on the table caps burst spend. Production and Terraform both target **50 read** and **50 write** request units per second, with the server pacing deletes and imports to stay under that cap (see below). AWS Budgets can email when DynamoDB spend in this account passes 5 USD in a month.

### Encryption key

Use the AWS-managed key. It has no monthly fee, needs no permissions of its own, and its use shows in CloudTrail. A customer-managed key costs 1 USD a month and adds the power to change its policy or disable it, which makes the table unreadable. That is useful for compliance rules or for sharing across accounts, and neither applies here. The table can be switched later without moving data.

## Cost

About 0.01 USD a month or less for one person who trains daily. An hour of paddling is about 19 KB stored and 120 write units. At us-east-1 prices:

| Part | Price | One hour a day |
|---|---|---|
| Writes | 0.625 USD per million | 0.002 USD a month |
| Reads | 0.125 USD per million | Under 0.001 USD a month |
| Storage | First 25 GB free | 0 (7 MB a year) |
| Point-in-time recovery | 0.20 USD per GB a month | 0.002 USD a month after a year |
| Encryption requests | First 20,000 a month free | 0 |

### Throughput maximums

Open sign-up makes abuse possible. Lowering the table’s on-demand maximum is the main guardrail before application rate limits.

**Planned production caps:** **50 read** and **50 write** request units per second (`max_read_request_units` and `max_write_request_units` in Terraform). That is enough for normal saves, multi-workout imports, export, and full account delete only after the server deletes in **smaller batches** and retries when DynamoDB is busy (tracked in the account-storage server work, including pull request #20).

**Do not lower the live table to 50/50 until that server code is deployed.** A table already at 500/500 can stay there until production runs the smaller-batch server; then run `terraform apply` in this root to match Terraform’s defaults. Applying the cap before the deploy would throttle legitimate full deletes.

Tune the caps in `terraform.tfvars` if needed. DynamoDB may briefly exceed a maximum using burst capacity; treat the cap as a target, not a hard ceiling.

### DynamoDB cost budget

With `budget_alert_email` set in `terraform.tfvars`, Terraform creates a **free** AWS Budgets monitor (email alerts only; budget reports cost extra and are not used here). It covers **DynamoDB spend in this AWS account** (`LinkedAccount` plus `Service` filters). That is the whole DynamoDB bill in the account, not one table name, unless you later activate a cost allocation tag on `app` and add a `TagKeyValue` filter. The budget emails when actual or forecasted spend exceeds **5 USD** in a month.

## Setup

Set up Cognito first ([`cognito-setup.md`](../cognito/cognito-setup.md)). Storage stays off without it.

Steps 1 and 7 need an administrator. In step 3, use any credentials that can read the Lightsail service.

1. In IAM, create two policies and one user:
   - Policy `paddleerg-data-access` from [`access-policy.json`](access-policy.json). Use this exact name. It is what the server will be allowed to do.
   - Policy `paddleerg-data-setup` from [`apply-policy.json`](apply-policy.json). It can create the table and the role, and can give the role only the policy above.
   - User `paddleerg-data-setup` with only the second policy, and an access key. Do not reuse `paddleerg-deploy`.
2. Copy `infra/data/terraform.tfvars.example` to `infra/data/terraform.tfvars`.
3. Find the identity of the running service, and set it as `service_principal_arn`:

```bash
aws lightsail get-container-services --service-name paddleerg --region us-east-1 \
  --query 'containerServices[0].principalArn' --output text
```

4. Apply this root with the `paddleerg-data-setup` key. Read the plan first: it should add one table, one role and one policy attachment.

```bash
cd infra/data
terraform init
terraform apply
```

5. In GitHub, under Settings > Secrets and variables > Actions > **Variables**, add `DATA_TABLE_NAME` and `DATA_ROLE_ARN` from the Terraform outputs. They are not secret. Production `DATA_ROLE_ARN` is `arn:aws:iam::865389332728:role/paddleerg-data`. A later deploy keeps a live table and role when those values are already set, so update the GitHub variable before relying on a deploy to change the role.
6. Run the **Deploy production** workflow, then check that storage works:
   - `https://<app>/api/config` returns `{"storage": true}`.
   - Signed in on the web app, run this in the browser console. A `usage` reply proves that the server reached the table. A 503 means that it could not. The web app uses an httpOnly session cookie, not bearer tokens in `localStorage`.

```js
await (await fetch('/api/account', { credentials: 'include' })).json();
```

Set `TOKEN_ENCRYPTION_KEY` on the server (32 random bytes, base64) before linking Strava on an account; otherwise Strava tokens cannot be stored encrypted.

7. Delete the `paddleerg-data-setup` access key. It could point the role at another identity, so it should not outlive the setup.

Keep `terraform.tfstate`. It holds no secrets, but Terraform needs it for later changes.

If the Lightsail service is ever recreated, its `principalArn` changes. Repeat steps 3 and 4.

## If the role does not work

AWS documents `principalArn` for giving a Lightsail container service access to resources in your account, but this has **not been tried on this service**. If step 6 returns 503, look in the Lightsail container log for `account_api_error`. `CredentialsProviderError` means the container has no AWS identity. `AccessDenied` means the role does not trust it: check step 3.

If it cannot be made to work, use a key instead:

1. Create an IAM user `paddleerg-data-app` with only the `paddleerg-data-access` policy, and an access key.
2. Add that key as the GitHub **secrets** `DATA_AWS_ACCESS_KEY_ID` and `DATA_AWS_SECRET_ACCESS_KEY`.
3. Delete the `DATA_ROLE_ARN` variable and run the deploy again.

This is weaker. The key does not expire, and anyone who can read the Lightsail deployment, including `paddleerg-deploy`, can read it. Replace it regularly.

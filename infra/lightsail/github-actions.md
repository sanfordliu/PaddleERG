# GitHub Actions → Lightsail production

Pushing to `main` runs [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml):
typecheck + Jest, then an image roll with `deploy-image.sh`.

## One-time GitHub setup

1. Add repository secrets (Settings → Secrets and variables → Actions):

| Secret | Notes |
|---|---|
| `AWS_ACCESS_KEY_ID` | IAM user with `lightsail:*` (same policy as local deploy) |
| `AWS_SECRET_ACCESS_KEY` | Matching secret access key |
| `STRAVA_CLIENT_ID` | From Strava API settings |
| `STRAVA_CLIENT_SECRET` | Server-only; never `EXPO_PUBLIC_*` |
| `COGNITO_USER_POOL_ID` | Optional until the Cognito pool exists. Leave unset to keep sign-in hidden. |
| `COGNITO_CLIENT_ID` | Optional. Cognito app client id |
| `COGNITO_CLIENT_SECRET` | Optional. Cognito app client secret (server only) |
| `COGNITO_DOMAIN` | Optional. Cognito hosted domain hostname |
| `COGNITO_GOOGLE_ENABLED` | Optional. `true` after Google federation is configured |
| `COGNITO_APPLE_ENABLED` | Optional. `true` after Apple federation is configured |
| `DATA_AWS_ACCESS_KEY_ID` | Optional until account storage is wired. Key scoped to the data table only. |
| `DATA_AWS_SECRET_ACCESS_KEY` | Matching secret for the data-table key. |
| `TOKEN_ENCRYPTION_KEY` | Optional until account storage is wired. 32 random bytes, base64 (`openssl rand -base64 32`). Required for DynamoDB browser sessions and server-side Strava tokens once `DATA_TABLE_NAME` is set. |

AI settings can be repository **variables** or secrets. Leave them unset until each value exists. A `main` deploy still succeeds while they are unset. The job must not print them.

| Variable or secret | Notes |
|---|---|
| `BEDROCK_ROLE_ARN` | Optional until `paddleerg-bedrock` exists. Not a secret. If unset, the deploy keeps the role ARN already on the Lightsail service. |
| `BEDROCK_MODEL_ID` | Optional. Default `nvidia.nemotron-super-3-120b`. A deploy keeps the live Lightsail value when this is unset. |
| `BEDROCK_REGION` | Optional. Default `us-east-1`. |
| `AI_ENABLED` | Optional. Stays `false` until the role exists and turning AI on is approved. Set to `true` only for that approved turn-on. |

`deploy-image.sh` omits Cognito environment variables when the required `COGNITO_*` secrets are unset and the live service has no Cognito config. If the live service already has Cognito values, a later deploy keeps those live values so stale GitHub secrets cannot point production at a previous user pool. Update the GitHub `COGNITO_*` secrets to the pool production should use.

If the live service already has `DATA_TABLE_NAME` and `DATA_ROLE_ARN`, a later deploy keeps those live values so stale GitHub variables cannot point production at a previous data role. Update the GitHub `DATA_ROLE_ARN` variable to the role production should use. `DATA_TABLE_NAME` stays `paddleerg-data`.

2. Ensure the Lightsail service `paddleerg` already exists (`npm run deploy:lightsail` once locally).

## Local parity

```bash
export STRAVA_CLIENT_ID=...
export STRAVA_CLIENT_SECRET=...
npm run deploy:lightsail:image
```

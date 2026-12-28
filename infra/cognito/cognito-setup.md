# Cognito sign-in setup

PaddleERG uses an Amazon Cognito user pool for app sign-in. Email, passkeys, Google, and Apple are all supported by Cognito. Passkeys and email one-time codes need the **Essentials** (or Plus) feature plan.

This Terraform root is separate from production Lightsail. It creates Cognito resources only. Do not apply Cognito from `infra/lightsail`.

Secrets stay on the server. Never put the Cognito client secret, Google client secret, or Apple private key in the client or in any `EXPO_PUBLIC_*` variable.

Merging this change to `main` deploys production with the `COGNITO_*` GitHub secrets still unset. The app hides sign-in until those values exist.

## Cost and accounts

**Cognito at one-user scale.** New user pools default to Essentials. Amazon Cognito Essentials includes a free tier of 10,000 monthly active users per month per AWS account or organization. That free tier does not expire after the 12-month AWS Free Tier. One person signing in is one MAU, so Cognito identity charges are $0. Plus has no free tier; stay on Essentials.

**Default Cognito email.** Confirmation and sign-in codes use Cognito's default sender, capped at 50 emails per day per AWS account. That is enough for one-user testing. Move the pool to Amazon SES before more people rely on codes.

**Google.** A Google OAuth web client has no standing fee.

**Apple.** Sign in with Apple requires a paid Apple Developer Program membership (99 USD per year). A free Apple Developer Agreement account cannot create a Services ID or a Sign in with Apple key. Apple's [Supported capabilities](https://developer.apple.com/help/account/reference/supported-capabilities-ios/) list Sign in with Apple for the paid program.

## Why Cognito is its own Terraform root

`infra/lightsail` has no remote backend. State is a local `terraform.tfstate` file on the machine that last ran Terraform. GitHub Actions never runs Terraform; production deploys use `deploy-image.sh`.

`terraform apply` in `infra/lightsail` is not safe to use as a side effect of creating Cognito:

- Missing local state makes Terraform try to create the live `paddleerg` Lightsail service again.
- `deploy.sh` runs `terraform apply` twice, including a deployment when `container_image` is set. That redeploys production.
- An outdated or empty `container_image` can change the live deployment resource.

Cognito lives in `infra/cognito` so `terraform apply` there cannot read, change, or redeploy Lightsail.

## Ordered checklist

Do these steps in order. Stop after email and passkeys if you do not want Google or Apple yet. The app shows only methods the server has configured.

### 1. Email and passkeys

1. Create a **separate** IAM user for Cognito. Do not reuse the Lightsail deploy user. Attach [`iam-policy.json`](iam-policy.json). That policy can manage Cognito user pools only. It has no `lightsail:*` actions.
2. Confirm the live app URL:
   ```bash
   terraform -chdir=infra/lightsail output -raw service_url
   ```
   If that local Lightsail state is missing, copy the HTTPS URL from the Lightsail console. Do not run `terraform apply` in `infra/lightsail` to look it up.
3. Copy `infra/cognito/terraform.tfvars.example` to `infra/cognito/terraform.tfvars`. Set `production_app_url` to that HTTPS origin. Leave Google and Apple empty.
4. Apply **only** the Cognito root, with the Cognito IAM user's credentials:
   ```bash
   cd infra/cognito
   terraform init
   terraform apply
   ```
5. Copy outputs into `server/.env` for local runs, or into GitHub Actions secrets for production:
   ```bash
   terraform output cognito_user_pool_id
   terraform output cognito_client_id
   terraform output -raw cognito_client_secret
   terraform output cognito_domain
   ```
   ```bash
   COGNITO_REGION=us-east-1
   COGNITO_USER_POOL_ID=...
   COGNITO_CLIENT_ID=...
   COGNITO_CLIENT_SECRET=...
   COGNITO_DOMAIN=....auth.us-east-1.amazoncognito.com
   COGNITO_REDIRECT_URI=http://localhost:8788/auth/callback
   COGNITO_GOOGLE_ENABLED=false
   COGNITO_APPLE_ENABLED=false
   ```
6. For production, add GitHub secrets `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_CLIENT_SECRET`, and `COGNITO_DOMAIN`. Leave `COGNITO_GOOGLE_ENABLED` and `COGNITO_APPLE_ENABLED` unset or `false`. Redeploy. Sign-in then shows email and passkey only.
7. Passkeys use a WebAuthn relying party ID. Production should use the Lightsail hostname (the default when `production_app_url` is set). For local web passkeys, set `cognito_passkey_rp_id = "localhost"` and apply the Cognito root again. Changing the relying party ID later forces users to register passkeys again.
8. Sign in once with email, then add a passkey from the account screen. Account settings lists registered passkeys and can revoke one. Listing and revoking use the signed-in user's access token on the server.

### 2. Google

1. In Google Auth Platform, create a **Web application** OAuth client.
2. Authorized JavaScript origin: `https://<prefix>.auth.<region>.amazoncognito.com`
3. Authorized redirect URI: the `cognito_google_idp_redirect` output (`https://<prefix>.auth.<region>.amazoncognito.com/oauth2/idpresponse`)
4. Authorized domain: `amazoncognito.com`
5. Scopes: `openid`, `email`, `profile`
6. Put `google_client_id` and `google_client_secret` in `infra/cognito/terraform.tfvars` and apply the Cognito root again.
7. Set `COGNITO_GOOGLE_ENABLED=true` on the server (local `.env` and the GitHub secret) and redeploy. The Google button appears only after that flag is true.

### 3. Apple

Skip this until you have a paid Apple Developer Program membership.

1. Enroll in the Apple Developer Program if you are not already a member. Sign in with Apple is not available on a free Apple developer account.
2. Use the Account Holder or Admin role.
3. Create an App ID with Sign in with Apple (`com.paddleerg.app` matches the Expo iOS bundle id).
4. Create a Services ID. That identifier is the Cognito Apple client id.
5. Configure the Services ID:
   - Domain: `<prefix>.auth.<region>.amazoncognito.com`
   - Return URL: `https://<prefix>.auth.<region>.amazoncognito.com/oauth2/idpresponse`
6. Create a Sign in with Apple key and download the `.p8` file (once). Record the Key ID and Team ID.
7. Put Services ID, Team ID, Key ID, and private key in Cognito Terraform and apply the Cognito root again.
8. Set `COGNITO_APPLE_ENABLED=true` on the server and redeploy.

Apple's Cognito client secret is a JWT that Cognito generates from the private key. If you rotate or revoke the Apple key, update the IdP.

## Cognito support (checked against current docs)

| Method | Cognito support | Notes |
|---|---|---|
| Email sign-in | Yes | Users sign in with email as the username. Password sign-in is on every plan. Email one-time codes need Essentials or Plus. |
| Passkeys | Yes | WebAuthn first factor on Essentials or Plus. Users must sign in once with email, Google, or Apple before they can register a passkey. |
| Google | Yes | Social IdP. Needs a Cognito domain and a Google OAuth web client. |
| Apple | Yes | Social IdP (`SignInWithApple`). Needs a Cognito domain, a paid Apple Developer Program membership, and Apple Sign In artifacts. |

## Sign-in flow

1. The app talks only to the PaddleERG API. `GET /auth/config` tells the client which methods to show.
2. Email password, email code, and passkey requests go to `/auth/*`. The server adds the Cognito client secret hash.
3. Google and Apple start at `GET /auth/authorize?provider=…`, Cognito completes federation, then `/auth/callback` stores a one-time `sid`.
4. The app opens `/auth-callback?sid=…` and redeems tokens once.

While Cognito is unconfigured, the home screen, Settings, and `/sign-in` hide the account entry points. Workout, Bluetooth, and Strava keep working as they do today.

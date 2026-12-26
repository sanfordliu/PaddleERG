# Cognito sign-in setup

PaddleERG uses an Amazon Cognito user pool for app sign-in. Email, Google, Apple, and passkeys are all supported by Cognito. Passkeys and email one-time codes need the **Essentials** (or Plus) feature plan. This repo defines the pool in Terraform; it does not create live AWS resources until you apply.

Secrets stay on the server. Never put the Cognito client secret, Google client secret, or Apple private key in the client or in any `EXPO_PUBLIC_*` variable.

## What you must provide

| Item | Why |
|---|---|
| AWS account + credentials that can manage Cognito | Create the user pool, domain, and app client |
| IAM permission for `cognito-idp:*` on the Terraform user | Current Lightsail deploy policy is `lightsail:*` only |
| Optional: Google OAuth client id and secret | Enable Continue with Google |
| Optional: Apple Services ID, Team ID, Key ID, `.p8` key | Enable Continue with Apple |
| Cognito domain prefix | Must be globally unique; change `cognito_domain_prefix` if `paddleerg` is taken |

Until those values exist, the app still shows the sign-in screen. Live sign-in stays unavailable.

## Cognito support (checked against current docs)

| Method | Cognito support | Notes |
|---|---|---|
| Email sign-in | Yes | Users sign in with email as the username. Password sign-in is on every plan. Email one-time codes need Essentials or Plus. |
| Google | Yes | Social IdP. Needs a Cognito domain and a Google OAuth web client. |
| Apple | Yes | Social IdP (`SignInWithApple`). Needs a Cognito domain and Apple Sign In artifacts. |
| Passkeys | Yes | WebAuthn first factor on Essentials or Plus. Users must sign in once with email, Google, or Apple before they can register a passkey. |

No requested method is missing from Cognito.

## Apply Terraform (when you are ready)

Do this only after you decide to create AWS resources. This change does not apply Terraform for you.

```bash
cd infra/lightsail
# Fill terraform.tfvars, including Google/Apple values if you have them
terraform init
terraform apply
```

Then copy outputs into `server/.env` for local runs:

```bash
terraform output cognito_user_pool_id
terraform output cognito_client_id
terraform output -raw cognito_client_secret
terraform output cognito_domain
```

```bash
# server/.env
COGNITO_REGION=us-east-1
COGNITO_USER_POOL_ID=...
COGNITO_CLIENT_ID=...
COGNITO_CLIENT_SECRET=...
COGNITO_DOMAIN=....auth.us-east-1.amazoncognito.com
COGNITO_REDIRECT_URI=http://localhost:8788/auth/callback
COGNITO_GOOGLE_ENABLED=true   # only after Google is configured
COGNITO_APPLE_ENABLED=true    # only after Apple is configured
```

For local passkey testing, set `cognito_passkey_rp_id = "localhost"` and apply again. Production should use the Lightsail hostname (Terraform default). Changing the relying party ID later forces users to register passkeys again.

## Google credentials

1. In Google Auth Platform, create a **Web application** OAuth client.
2. Authorized JavaScript origin: `https://<prefix>.auth.<region>.amazoncognito.com`
3. Authorized redirect URI: `https://<prefix>.auth.<region>.amazoncognito.com/oauth2/idpresponse`
4. Authorized domain: `amazoncognito.com`
5. Scopes: `openid`, `email`, `profile`
6. Put the client id and secret in Terraform (`google_client_id`, `google_client_secret`) and apply.

Cognito callback after Google: `{API}/auth/callback` (already registered on the app client).

## Apple credentials

You need the Account Holder or Admin role on the Apple Developer account.

1. Create an App ID with Sign in with Apple (`com.paddleerg.app` matches the Expo iOS bundle id).
2. Create a Services ID. That identifier is the Cognito Apple client id.
3. Configure the Services ID:
   - Domain: `<prefix>.auth.<region>.amazoncognito.com`
   - Return URL: `https://<prefix>.auth.<region>.amazoncognito.com/oauth2/idpresponse`
4. Create a Sign in with Apple key and download the `.p8` file (once). Record the Key ID and Team ID.
5. Put Services ID, Team ID, Key ID, and private key in Terraform and apply.

Apple's Cognito client secret is a JWT that Cognito generates from the private key. If you rotate or revoke the Apple key, update the IdP.

## GitHub Actions

After the pool exists, add these repository secrets so image deploys keep Cognito env vars:

| Secret | Purpose |
|---|---|
| `COGNITO_USER_POOL_ID` | User pool id |
| `COGNITO_CLIENT_ID` | App client id |
| `COGNITO_CLIENT_SECRET` | App client secret (server only) |
| `COGNITO_DOMAIN` | Hosted domain hostname |
| `COGNITO_GOOGLE_ENABLED` | `true` after Google is configured |
| `COGNITO_APPLE_ENABLED` | `true` after Apple is configured |

Day-to-day image deploys do not run Terraform. Creating the pool is a separate apply.

## Sign-in flow

1. The app talks only to the PaddleERG API.
2. Email password, email code, and passkey requests go to `/auth/*`. The server adds the Cognito client secret hash.
3. Google and Apple start at `GET /auth/authorize?provider=…`, Cognito completes federation, then `/auth/callback` stores a one-time `sid`.
4. The app opens `/auth-callback?sid=…` and redeems tokens once.

Cognito default email sending is enough for early testing and has a low daily cap. Move the pool to Amazon SES before real users rely on confirmation or sign-in codes.

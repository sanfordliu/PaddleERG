#!/usr/bin/env bash
# Build, push, and roll a new Lightsail Containers deployment (no Terraform state).
# Used by GitHub Actions on main. Requires the paddleerg service to already exist.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"
SERVICE_NAME="${LIGHTSAIL_SERVICE_NAME:-paddleerg}"
IMAGE_TAG="paddleerg:latest"
LABEL="app"
CONTAINER_PORT="${CONTAINER_PORT:-8080}"

need() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "Missing required env var ${name}" >&2
    exit 1
  fi
}

need STRAVA_CLIENT_ID
need STRAVA_CLIENT_SECRET

echo "==> Checking Lightsail service ${SERVICE_NAME}…"
SERVICE_JSON="$(aws lightsail get-container-services \
  --region "${REGION}" \
  --service-name "${SERVICE_NAME}" \
  --output json)"
SERVICE_URL="$(printf '%s' "${SERVICE_JSON}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["containerServices"][0]["url"].rstrip("/"))')"
STATE="$(printf '%s' "${SERVICE_JSON}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["containerServices"][0]["state"])')"
echo "  url=${SERVICE_URL}"
echo "  state=${STATE}"

if [[ "${STATE}" == "DISABLED" ]]; then
  echo "Service is DISABLED; aborting." >&2
  exit 1
fi

echo "==> Waiting for service READY/RUNNING…"
for _ in $(seq 1 60); do
  STATE="$(aws lightsail get-container-services \
    --region "${REGION}" \
    --service-name "${SERVICE_NAME}" \
    --query 'containerServices[0].state' \
    --output text)"
  echo "  state=${STATE}"
  if [[ "${STATE}" == "READY" || "${STATE}" == "RUNNING" ]]; then
    break
  fi
  sleep 10
done

echo "==> Building Docker image (${IMAGE_TAG}, linux/amd64)…"
docker build --platform linux/amd64 -t "${IMAGE_TAG}" "${ROOT}"

echo "==> Pushing image to Lightsail…"
# Command substitution + set -e exits before echo; capture status so the
# Lightsail/lightsailctl error is visible in CI logs.
PUSH_STATUS=0
PUSH_OUT="$(aws lightsail push-container-image \
  --region "${REGION}" \
  --service-name "${SERVICE_NAME}" \
  --label "${LABEL}" \
  --image "${IMAGE_TAG}" 2>&1)" || PUSH_STATUS=$?
echo "${PUSH_OUT}"
if [[ "${PUSH_STATUS}" -ne 0 ]]; then
  echo "Lightsail image push failed (exit ${PUSH_STATUS})." >&2
  exit "${PUSH_STATUS}"
fi

CONTAINER_IMAGE="$(printf '%s\n' "${PUSH_OUT}" | sed -n 's/.*Refer to this image as "\([^"]*\)".*/\1/p' | tail -1)"
if [[ -z "${CONTAINER_IMAGE}" ]]; then
  CONTAINER_IMAGE="$(printf '%s\n' "${PUSH_OUT}" | grep -Eo ":${SERVICE_NAME}\\.${LABEL}\\.[0-9]+" | tail -1 || true)"
fi
if [[ -z "${CONTAINER_IMAGE}" ]]; then
  echo "Could not parse Lightsail image name from push output." >&2
  exit 1
fi
echo "Using image: ${CONTAINER_IMAGE}"

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

export CONTAINER_IMAGE SERVICE_URL CONTAINER_PORT

# Read the live container environment without printing it. A later deploy
# keeps BEDROCK_ROLE_ARN and the other AI settings when GitHub leaves them unset,
# keeps a live Cognito pool when GitHub secrets still name a previous pool,
# and keeps a live data table and role when GitHub variables still name a previous account.
echo "==> Reading current service settings…"
aws lightsail get-container-services \
  --region "${REGION}" \
  --service-name "${SERVICE_NAME}" \
  --output json > "${TMP}/live-service.json"

python3 - "${TMP}/containers.json" "${TMP}/live-service.json" <<'PY'
import json, os, sys
path = sys.argv[1]
live_path = sys.argv[2]

def live_app_env(service_doc):
  services = service_doc.get("containerServices") or []
  if not services:
    return {}
  svc = services[0]
  for key in ("nextDeployment", "currentDeployment"):
    dep = svc.get(key) or {}
    containers = dep.get("containers") or {}
    app = containers.get("app") or {}
    env = app.get("environment") or {}
    if env:
      return env
  return {}

def pick(name, live, default=""):
  value = os.environ.get(name, "").strip()
  if value:
    return value
  live_value = str(live.get(name) or "").strip()
  if live_value:
    return live_value
  return default

with open(live_path, encoding="utf-8") as f:
  live = live_app_env(json.load(f))

ai_raw = pick("AI_ENABLED", live, "false")
doc = {
  "app": {
    "image": os.environ["CONTAINER_IMAGE"],
    "ports": {os.environ["CONTAINER_PORT"]: "HTTP"},
    "environment": {
      "PORT": os.environ["CONTAINER_PORT"],
      "STATIC_DIR": "/app/server/public",
      "STRAVA_CLIENT_ID": os.environ["STRAVA_CLIENT_ID"],
      "STRAVA_CLIENT_SECRET": os.environ["STRAVA_CLIENT_SECRET"],
      "STRAVA_REDIRECT_URI": f"{os.environ['SERVICE_URL']}/strava/callback",
      "CLIENT_RETURN_URL": os.environ["SERVICE_URL"],
      "CORS_ORIGINS": os.environ["SERVICE_URL"],
      "AI_ENABLED": "true" if ai_raw.lower() == "true" else "false",
      "BEDROCK_MODEL_ID": pick("BEDROCK_MODEL_ID", live, "us.anthropic.claude-haiku-5-5"),
      "BEDROCK_REGION": pick("BEDROCK_REGION", live, "us-east-1"),
    },
  }
}
env = doc["app"]["environment"]
cognito_keys = [
  "COGNITO_USER_POOL_ID",
  "COGNITO_CLIENT_ID",
  "COGNITO_CLIENT_SECRET",
  "COGNITO_DOMAIN",
]
github_cognito = [os.environ.get(name, "").strip() for name in cognito_keys]
live_cognito = [str(live.get(name) or "").strip() for name in cognito_keys]
# Keep the live Cognito pool when it is already configured. GitHub secrets can
# still name the previous management-account pool, and a later deploy must not
# point production back at that pool. GitHub values apply only when the live
# service has no Cognito config yet.
if all(live_cognito):
  env["COGNITO_REGION"] = str(live.get("COGNITO_REGION") or "us-east-1").strip() or "us-east-1"
  env["COGNITO_USER_POOL_ID"] = live_cognito[0]
  env["COGNITO_CLIENT_ID"] = live_cognito[1]
  env["COGNITO_CLIENT_SECRET"] = live_cognito[2]
  env["COGNITO_DOMAIN"] = live_cognito[3]
  env["COGNITO_REDIRECT_URI"] = f"{os.environ['SERVICE_URL']}/auth/callback"
  env["COGNITO_GOOGLE_ENABLED"] = str(live.get("COGNITO_GOOGLE_ENABLED") or "false").strip() or "false"
  env["COGNITO_APPLE_ENABLED"] = str(live.get("COGNITO_APPLE_ENABLED") or "false").strip() or "false"
elif all(github_cognito):
  env["COGNITO_REGION"] = os.environ.get("COGNITO_REGION", "us-east-1").strip() or "us-east-1"
  env["COGNITO_USER_POOL_ID"] = github_cognito[0]
  env["COGNITO_CLIENT_ID"] = github_cognito[1]
  env["COGNITO_CLIENT_SECRET"] = github_cognito[2]
  env["COGNITO_DOMAIN"] = github_cognito[3]
  env["COGNITO_REDIRECT_URI"] = f"{os.environ['SERVICE_URL']}/auth/callback"
  env["COGNITO_GOOGLE_ENABLED"] = os.environ.get("COGNITO_GOOGLE_ENABLED", "false").strip() or "false"
  env["COGNITO_APPLE_ENABLED"] = os.environ.get("COGNITO_APPLE_ENABLED", "false").strip() or "false"
# Account storage is also omitted until it is set up. See infra/data/data-setup.md.
# Keep the live table and role when they are already configured. GitHub variables
# can still name the previous management-account role, and a later deploy must not
# point production back at that role. GitHub values apply only when the live
# service has no data-table role yet.
live_data_table = str(live.get("DATA_TABLE_NAME") or "").strip()
live_data_role = str(live.get("DATA_ROLE_ARN") or "").strip()
github_data_table = os.environ.get("DATA_TABLE_NAME", "").strip()
github_data_role = os.environ.get("DATA_ROLE_ARN", "").strip()
data_key = os.environ.get("DATA_AWS_ACCESS_KEY_ID", "").strip()
data_secret = os.environ.get("DATA_AWS_SECRET_ACCESS_KEY", "").strip()
token_key = os.environ.get("TOKEN_ENCRYPTION_KEY", "").strip()
live_token_key = str(live.get("TOKEN_ENCRYPTION_KEY") or "").strip()
if live_data_table and live_data_role:
  env["DATA_TABLE_NAME"] = live_data_table
  env["DATA_REGION"] = str(live.get("DATA_REGION") or "us-east-1").strip() or "us-east-1"
  env["DATA_ROLE_ARN"] = live_data_role
  if live_token_key:
    env["TOKEN_ENCRYPTION_KEY"] = live_token_key
  elif token_key:
    env["TOKEN_ENCRYPTION_KEY"] = token_key
elif github_data_table:
  env["DATA_TABLE_NAME"] = github_data_table
  env["DATA_REGION"] = "us-east-1"
  if github_data_role:
    env["DATA_ROLE_ARN"] = github_data_role
  elif data_key and data_secret:
    # Fallback only: a key that can reach this table and nothing else, never the deploy key.
    env["AWS_ACCESS_KEY_ID"] = data_key
    env["AWS_SECRET_ACCESS_KEY"] = data_secret
  if token_key:
    env["TOKEN_ENCRYPTION_KEY"] = token_key
  elif live_token_key:
    env["TOKEN_ENCRYPTION_KEY"] = live_token_key
# Role ARN is not a secret. Keep a live value when GitHub has not set one yet.
# Omit it until an administrator creates the role.
bedrock_role = pick("BEDROCK_ROLE_ARN", live, "")
if bedrock_role:
  env["BEDROCK_ROLE_ARN"] = bedrock_role
with open(path, "w", encoding="utf-8") as f:
  json.dump(doc, f)
PY

cat > "${TMP}/public-endpoint.json" <<EOF
{
  "containerName": "app",
  "containerPort": ${CONTAINER_PORT},
  "healthCheck": {
    "healthyThreshold": 2,
    "unhealthyThreshold": 2,
    "timeoutSeconds": 2,
    "intervalSeconds": 5,
    "path": "/health",
    "successCodes": "200"
  }
}
EOF

echo "==> Creating Lightsail deployment…"
aws lightsail create-container-service-deployment \
  --region "${REGION}" \
  --service-name "${SERVICE_NAME}" \
  --containers "file://${TMP}/containers.json" \
  --public-endpoint "file://${TMP}/public-endpoint.json" \
  --output json >/dev/null

echo "==> Waiting for deployment…"
for _ in $(seq 1 90); do
  STATE="$(aws lightsail get-container-services \
    --region "${REGION}" \
    --service-name "${SERVICE_NAME}" \
    --query 'containerServices[0].state' \
    --output text)"
  echo "  state=${STATE}"
  if [[ "${STATE}" == "RUNNING" || "${STATE}" == "READY" ]]; then
    break
  fi
  if [[ "${STATE}" == "DISABLED" ]]; then
    echo "Service became DISABLED during deploy." >&2
    exit 1
  fi
  sleep 10
done

echo
echo "Deployed."
echo "  URL:    ${SERVICE_URL}"
echo "  Health: ${SERVICE_URL}/health"
curl -fsS "${SERVICE_URL}/health"
echo

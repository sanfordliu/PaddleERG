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

python3 - "${TMP}/containers.json" <<'PY'
import json, os, sys
path = sys.argv[1]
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
      "AI_ENABLED": "true" if os.environ.get("AI_ENABLED", "").strip().lower() == "true" else "false",
      "BEDROCK_MODEL_ID": os.environ.get("BEDROCK_MODEL_ID", "").strip() or "us.anthropic.claude-haiku-5-5",
      "BEDROCK_REGION": "us-east-1",
    },
  }
}
env = doc["app"]["environment"]
cognito_required = [
  os.environ.get("COGNITO_USER_POOL_ID", "").strip(),
  os.environ.get("COGNITO_CLIENT_ID", "").strip(),
  os.environ.get("COGNITO_CLIENT_SECRET", "").strip(),
  os.environ.get("COGNITO_DOMAIN", "").strip(),
]
# Unset GitHub secrets stay empty. Omit Cognito env so a deploy before the
# pool exists matches today's container environment.
if all(cognito_required):
  env["COGNITO_REGION"] = os.environ.get("COGNITO_REGION", "us-east-1").strip() or "us-east-1"
  env["COGNITO_USER_POOL_ID"] = cognito_required[0]
  env["COGNITO_CLIENT_ID"] = cognito_required[1]
  env["COGNITO_CLIENT_SECRET"] = cognito_required[2]
  env["COGNITO_DOMAIN"] = cognito_required[3]
  env["COGNITO_REDIRECT_URI"] = f"{os.environ['SERVICE_URL']}/auth/callback"
  env["COGNITO_GOOGLE_ENABLED"] = os.environ.get("COGNITO_GOOGLE_ENABLED", "false").strip() or "false"
  env["COGNITO_APPLE_ENABLED"] = os.environ.get("COGNITO_APPLE_ENABLED", "false").strip() or "false"
# Account storage is also omitted until it is set up. See infra/data/data-setup.md.
data_table = os.environ.get("DATA_TABLE_NAME", "").strip()
data_role = os.environ.get("DATA_ROLE_ARN", "").strip()
data_key = os.environ.get("DATA_AWS_ACCESS_KEY_ID", "").strip()
data_secret = os.environ.get("DATA_AWS_SECRET_ACCESS_KEY", "").strip()
token_key = os.environ.get("TOKEN_ENCRYPTION_KEY", "").strip()
if data_table:
  env["DATA_TABLE_NAME"] = data_table
  env["DATA_REGION"] = "us-east-1"
  if data_role:
    env["DATA_ROLE_ARN"] = data_role
  elif data_key and data_secret:
    # Fallback only: a key that can reach this table and nothing else, never the deploy key.
    env["AWS_ACCESS_KEY_ID"] = data_key
    env["AWS_SECRET_ACCESS_KEY"] = data_secret
  if token_key:
    env["TOKEN_ENCRYPTION_KEY"] = token_key
# Role ARN is not a secret. Omit it until an administrator creates the role.
bedrock_role = os.environ.get("BEDROCK_ROLE_ARN", "").strip()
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

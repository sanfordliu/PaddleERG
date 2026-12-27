# paddleerg monorepo

- **`client/`** — Expo / React Native app. See [`client/AGENTS.md`](client/AGENTS.md) for Expo conventions.
- **`shared/`** — Workout format, validator, totals, load limits, built-in workouts, AI draft conversion and today’s workout ranking. Plain TypeScript with no React Native imports, used by the client and the server.
- **`server/`** — Strava OAuth API (Express; also serves the web export in production). Secrets only in `server/.env` or Lightsail env (never client / `EXPO_PUBLIC_*`).
- **`infra/lightsail/`** — Terraform + `deploy.sh` for AWS Lightsail Containers (`paddleerg`).
- **`infra/cognito/`** — Separate Terraform root for the Cognito user pool. It cannot read or change Lightsail.
- **`infra/data/`** — Separate Terraform root for the DynamoDB table that stores account data. API: [`server/docs/account-api.md`](server/docs/account-api.md).

```bash
npm install
npm run dev              # client :8081 + server :8788
npm run typecheck
npm run test             # Jest + coverage thresholds
DATA_TEST_ENDPOINT=http://localhost:8000 npm run test # Also runs the DynamoDB Local tests
npm run deploy:lightsail # first-time service create
# Pushes to main auto-deploy via .github/workflows/deploy.yml
```

Never put `STRAVA_CLIENT_SECRET` or Cognito client secrets in the client or any `EXPO_PUBLIC_*` variable. Cognito setup notes: [`infra/cognito/cognito-setup.md`](infra/cognito/cognito-setup.md).

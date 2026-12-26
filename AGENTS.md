# paddleerg monorepo

- **`client/`** — Expo / React Native app. See [`client/AGENTS.md`](client/AGENTS.md) for Expo conventions.
- **`server/`** — Strava OAuth API (Express; also serves the web export in production). Secrets only in `server/.env` or Lightsail env (never client / `EXPO_PUBLIC_*`).
- **`infra/lightsail/`** — Terraform + `deploy.sh` for AWS Lightsail Containers (`paddleerg`).

```bash
npm install
npm run dev              # client :8081 + server :8788
npm run typecheck
npm run test             # Jest + coverage thresholds
npm run deploy:lightsail # first-time service create
# Pushes to main auto-deploy via .github/workflows/deploy.yml
```

Never put `STRAVA_CLIENT_SECRET` or Cognito client secrets in the client or any `EXPO_PUBLIC_*` variable. Cognito setup notes: [`infra/lightsail/cognito-setup.md`](infra/lightsail/cognito-setup.md).

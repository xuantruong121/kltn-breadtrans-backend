# Backend CI/CD

One workflow, `.github/workflows/ci.yml`: every change is checked, and a push to `main` is then deployed to the VPS.

The VPS side (installation, SSH key, rollback) is in [deploy-vps.md](deploy-vps.md), section 12.

## Triggers and branch policy

- `develop`: integration branch. A push runs the checks only. Nothing is deployed.
- `main`: production branch. It receives `develop` by pull request. A push runs the checks, then deploys.
- Pull requests target `main` and run the checks only.
- `workflow_dispatch` runs the checks by hand. It does not deploy.
- Do not create long-lived `staging`, `release`, or other branches.

A run on `main` is never cancelled by a newer one, because it may be deploying. Runs on other refs are.

## Job 1: `Backend CI / quality`

PostgreSQL 15 and Redis 7 are disposable GitHub Actions services. In order: `npm ci`, Prisma generate and validate, `prisma migrate deploy` on the temporary database, lint without auto-fix, typecheck, build, the full Jest suite, E2E tests. A failure stops the run.

## Job 2: `Deploy to VPS`

Runs only when job 1 passed, the event is a push to `main`, and the repository is this one (never a pull request or a fork).

It uses the GitHub environment `production` with four secrets: `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`. The host key is pinned. The key in the VPS `authorized_keys` is forced to run `scripts/deploy/deploy.sh` and nothing else.

`deploy.sh` stops at the first error:

1. Takes a lock, so two deployments cannot overlap.
2. Fetches `main`. With nothing new it exits.
3. Backs up the database (`pg_dump`, checked with `pg_restore -l`) into `~/pre-deploy-backups`, keeping the last 5.
4. Fast-forwards the code, builds `api` and `speaking-worker`, restarts only those two.
5. Waits until both are healthy, then calls `/api/health`.

It never touches Postgres, Redis, Caddy or any volume, and prints no service logs (the Actions log of a public repository is public).

Migrations run when `api` starts, on the real database, right after the backup. Review a migration that drops or changes a column before merging.

Changes to `Caddyfile`, `postgres`, `redis`, `postgres-backup` or `.env.production` are not deployed by this job. Apply them by hand on the VPS.

## Frontend

The frontend is a separate repository. Its workflow only checks; Vercel builds and publishes it when its branches change.

## Rollback

`deploy.sh` prints `DEPLOY_FAILED: …` and stops. Follow [deploy-vps.md](deploy-vps.md), section 12, "Khi triển khai hỏng". As of 2026-12-03 the rollback has not been exercised on the VPS.

## Secrets used by the checks

Job 1 needs no production secret. Test-only values are set in the workflow and provider integrations are mocked.

## GitHub ruleset (manual, recommended)

Settings → Rules → Rulesets, target `main`: require a pull request and the `Backend CI / quality` status check, forbid deletion and force-push. Whoever can write to `main` can run code on the VPS. Whether this is already set has not been checked from here.

## Troubleshooting

- Prisma engine errors: run `npx prisma generate` after installing dependencies.
- A Vercel Preview cannot reach a backend on someone's localhost, and the production API refuses origins that are not listed in `CORS_ORIGIN`.

# Contributing

## Before opening a PR

```sh
npm ci                 # one install for every app (npm workspaces)
npm run lint && npm run format:check && npm run typecheck && npm test
./scripts/verify.sh    # shell/Dockerfile/workflow lint, manifest builds and references, gitleaks
```

CI runs the same checks, plus the knowledge suites against a real Postgres, the retrieval eval, every `apps/**/tests/*.test.sh` and `deploy/*/tests/*.test.sh` fixture test, and the Console runtime e2e and a rendered-manifest smoke test on kind clusters.

For TypeScript fixtures not already covered by `npm test` or another required CI step, use the `TypeScript fixture tests` step in `.github/workflows/ci.yaml`. Add standalone `node:test` files to the explicit `node --test` command and to `nodeFixtureFiles` in `scripts/ci-gates.mjs`. Vitest discovers tests under each registered suite root using its Vitest config if it has one; add new suite roots to the workflow and to `vitestFixtureSuites` in `scripts/ci-gates.mjs`. Run the same commands locally from the repo root after `npm ci` with Node 24. Keep any shell predecessor running in CI until its replacement is covered there.

The parked suites in `tools/egress-smoke` and `tools/skills` are not registered yet: their existing failures must be resolved in their respective migration PRs before adding them to required CI.

## Conventions

- One kustomize base per component under `deploy/<component>/base/`; compose it into `clusters/home/base/kustomization.yaml`. Scripts, tests, helm values and the README sit beside `base/`.
- Every base includes the `deploy/components/labels` Component. A base that runs an application also labels itself `app.kubernetes.io/name: <component>`. Factory CronJobs take their shared policy from `deploy/components/factory-cronjob`.
- Images built here are referenced as `ghcr.io/gwkline/homelab/<app>:latest`; `deploy/deployer` rolls them out. Add new homelab workloads to the deployer's target list.
- Shell is POSIX `sh` unless it needs bash, and stays shellcheck-clean. TypeScript is ESM, run directly with `--experimental-strip-types` where no bundle is needed.
- Never commit secrets or kubeconfigs. Credentials come from 1Password through External Secrets.
- Comments explain why the code is the way it is now. History belongs in git, not in comments.

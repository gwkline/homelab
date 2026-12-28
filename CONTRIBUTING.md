# Contributing

## Before opening a PR

[Bun](https://bun.sh) 1.5.0, the version in `package.json`'s `packageManager`, installs dependencies; Node 24 runs the code and `npm run` runs the scripts. Without Bun on the machine, `npx --yes bun@1.5.0 install --frozen-lockfile` does the same install. Change dependencies with `bun add` or by editing a `package.json` and running `bun install`, then commit `bun.lock`. No dependency's install script runs (`trustedDependencies` is empty). The pinned Renovate CLI under `.github/renovate-cli/` keeps its own npm lockfile.

```sh
bun install --frozen-lockfile   # one install for every app (workspaces)
npm run lint && npm run format:check && npm run typecheck && npm test
./scripts/verify.sh    # shell/Dockerfile/workflow lint, manifest builds and references, gitleaks
```

CI runs the same checks, plus the knowledge suites against a real Postgres, the retrieval eval, every `apps/**/tests/*.test.sh` and `deploy/*/tests/*.test.sh` fixture test, and the ESO and work-t3code-desktop Node render tests. The path-scoped E2E workflow runs the Console runtime and rendered-manifest smoke tests, and the [operator bootstrap stack](tools/bootstrap-iac/README.md), on kind clusters.

Oxlint uses the `tsrs-lint` backend bundled with `tsrs` for type-aware lint rules. Oxfmt checks formatting separately. Typechecking still runs `effect-tsgo` to enforce Effect-specific diagnostics that `tsrs` does not report.

With Node 24, Docker, kind and kubectl installed, run the manifest smoke locally with `node scripts/ci/manifest-smoke.ts` after `bun install --frozen-lockfile`. Set `SMOKE_KEEP=1` to keep a cluster the script creates for inspection. Use `SMOKE_REUSE=1` only with an explicitly selected disposable kubeconfig: the smoke submits manifests and runs a Job in that context.

For TypeScript fixtures not already covered by `npm test` or another required CI step, use the `typescript-fixtures` lanes in `scripts/ci/lanes.ts`. On scoped runs, `unit-tests` runs the affected lanes. On full runs, the standalone `typescript-fixtures` job runs them. Add standalone `node:test` files to the explicit `node --test` command and to `nodeFixtureFiles` in `scripts/ci/ci-gates.ts`. Vitest discovers tests under each registered suite root using its Vitest config if it has one; add new suite roots to the lanes and to `vitestFixtureSuites` in `scripts/ci/ci-gates.ts`. Run the same commands locally from the repo root after `bun install --frozen-lockfile` with Node 24. Keep any shell predecessor running in CI until its replacement is covered there.

The parked suites in `tools/egress-smoke` and `tools/skills` are not registered yet: their existing failures must be resolved in their respective migration PRs before adding them to required CI.

## Conventions

- One kustomize base per component under `deploy/<component>/base/`; compose it into `clusters/home/base/kustomization.yaml`. Scripts, tests, helm values and the README sit beside `base/`.
- Every base includes the `deploy/components/labels` Component. A base that runs an application also labels itself `app.kubernetes.io/name: <component>`.
- Images built here are referenced as `ghcr.io/gwkline/homelab/<app>:latest`; the deployer resolves and rolls them out. Add new homelab workloads to the [deployer's target list](deploy/deployer/src/deploy.ts). Changes to the deployer's own pinned image or commands need a [manual apply](deploy/deployer/README.md#applied-by-hand).
- Shell is POSIX `sh` unless it needs bash, and stays shellcheck-clean. TypeScript is ESM, run directly with `--experimental-strip-types` where no bundle is needed.
- Never commit secrets or kubeconfigs. Credentials come from 1Password through External Secrets.
- Comments explain why the code is the way it is now. History belongs in git, not in comments.

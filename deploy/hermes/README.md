# hermes

The hermes agent gateway: a single-replica StatefulSet in `agents` whose entrypoint is `apps/hermes/src/main.ts`. `HOME=/data/home` lives on the PVC, so the Claude and Codex CLI logins survive rollouts. Hermes only reads from Kubernetes (`base/rbac.yaml`). Its factory tools would come from the Executor MCP gateway, which is not deployed (`deploy/executor`), so it has none; `base/cluster-guide.yaml` describes them to the agent.

On a fresh PVC the pod idles until `hermes setup --portal` has run ([docs/rebuild-runbook.md](../../docs/rebuild-runbook.md) 3.10).

The [desktop deployment plan](../../docs/hermes-desktop-plan.md) covers prerequisites for the proposed two-profile deployment on dedicated storage.

## Prerequisites

- `github-token` in `agents` (1Password `github-readonly`, via `deploy/github-tokens`).
- Optional: Secret `executor-client` (key `token`), issued by Executor for client id `hermes`. Without it the gateway boots with no factory tools.

  ```sh
  kubectl -n agents create secret generic executor-client --from-file=token=/path/to/token
  kubectl -n agents rollout restart statefulset hermes
  ```

## Environment contract

What the pod gives the agent. The entrypoint also writes these rules into `$HERMES_HOME/SOUL.md`, which hermes injects into every session.

- `GH_TOKEN` and `GITHUB_TOKEN` are set from Secret `github-token`, and `/secrets/token` is a read-only mount of the same token for code that needs a file. `gh` and `git` are installed, so `git push` and `gh api` work with no setup.
- Never write a token export into a command, a script's command line, `.bashrc` or `.profile`. Hermes' pre-exec scanner flags it and forces a human approval on every session, and the token is already in the environment.
- At every boot the entrypoint deletes each line of `$HOME/.bashrc` and `$HOME/.profile` that mentions `GH_TOKEN`, `GITHUB_TOKEN`, `GIT_ASKPASS`, `PASSWORD` or `SECRET`. Non-interactive shells don't read `.bashrc` anyway, so environment set there never reaches the agent's commands.
- If GitHub auth fails, check it with `gh api user -q .login` and report it. Rotating the token is an operator step (below).

## Apply

Part of `clusters/home`; the deployer rolls new images. Standalone: `kubectl apply -k deploy/hermes/base`.

### Console control room

The Console action executor uses Hermes' built-in authenticated API on the private `hermes-api.agents.svc:8642` Service. Only `console-actions` is allowed through the Hermes ingress policy. No pod exec privilege or browser access to the Hermes bearer is required. Only allowlisted Console action operators can read recent sessions or start a task. Each confirmed task starts a new Hermes session; re-running repeats the original text prompt without copying the conversation.

The `agents/hermes-console-api` ExternalSecret is omitted until the operator provisions the vault item. Applying this base does not remove an already-applied ExternalSecret. In an approved maintenance window, if the old ExternalSecret still exists, retire it with `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents delete externalsecret hermes-console-api --cascade=orphan`. Do not delete the target Secret or prune the ExternalSecret with cascading deletion: `deletionPolicy: Retain` governs provider-side deletion, not Kubernetes garbage collection of a Secret owned by the ExternalSecret.

For first enablement, have the operator provision the 1Password `hermes-console-api/token` bearer and review restoring the ExternalSecret. Ensure the operator is in `console-action-actors` and the Hermes Service and NetworkPolicy, the Console executor NetworkPolicy, and the updated `agents-egress-default` policy are applied. Once the Secret has synced, restart `statefulset/hermes` and `deployment/console-actions` in `agents`. Restart both again after key rotation. If existing Hermes profile configuration explicitly disables the API or sets a different host or port, remove those overrides before enabling it.

## Verify

- Boot logs show `[hermes] GitHub auth OK (<user>)`, or a WARNING naming the check that failed.
- `kubectl auth can-i create jobs.batch -n sandbox --as=system:serviceaccount:agents:hermes` returns `no`.

## Token rotation

Update the `token` field of `github-readonly` in 1Password. ESO syncs every 24 hours, or you can [request a sync](../../docs/secrets-inventory.md#contract). After it syncs, run `kubectl -n agents rollout restart statefulset hermes` so Hermes reads the new env vars.

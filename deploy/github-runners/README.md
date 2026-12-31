# Opt-in homelab CI runners

GitHub Actions uses `ubuntu-latest` unless the repository variable `HOMELAB_RUNNERS` is `true`. This base is not included in `clusters/home`; merging it neither installs ARC nor registers any runners. After opting in, only pushes to `main` and PRs from branches in this repository use `homelab-runner`. Scheduled and manually dispatched runs stay GitHub-hosted.

## Mandatory before registering runners or enabling the switch

In [Settings → Actions → General](https://github.com/gwkline/homelab/settings/actions) → **Fork pull request workflows from outside collaborators**, select **Require approval for all outside collaborators** and save. GitHub may label this option **Require approval for all external contributors**.

The `runs-on` expression keeps unmodified fork PRs on `ubuntu-latest`. A fork PR can edit the workflow that runs for that PR, including `runs-on`; without the approval requirement, a past contributor could target `homelab-runner` directly. The setting blocks **unapproved** fork workflows, not approved modified ones. Review workflow changes at the exact revision before approving; do not approve fork runs that can target the homelab. If that review is not practical, do not register this scale set. The variable is a routing switch for the checked-in workflow, not an access control for registered runners.

## Install and enable

Use an admin kubeconfig, Helm 3, and k3s 1.29 or later (the Docker daemon is a restartable init container). At least one Linux amd64 node must be schedulable with spare disk, CPU, and memory; the pinned Bun installer uses x64. From the checkout root, select the cluster explicitly:

```bash
export KUBECONFIG="$HOME/kubeconfig-homelab"
kubectl get priorityclass homelab-batch
kubectl apply -k deploy/github-runners/base
```

Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) limited to `gwkline/homelab` with **Repository permissions → Administration: Read and write**. A classic PAT with `repo` also works but is broader. Store it as `github_token` in `arc-runners/github-runner-token`, not as a GitHub Actions secret. Run the following in Bash with tracing off; the token is read from a hidden prompt and reaches kubectl over stdin, not through arguments or a file:

```bash
(
  set +x
  IFS= read -rs -p 'ARC GitHub PAT: ' arc_pat || exit 1
  printf '\n' >&2
  test -n "$arc_pat" || exit 1
  printf '%s' "$arc_pat" |
    kubectl -n arc-runners create secret generic github-runner-token \
      --from-file=github_token=/dev/stdin --dry-run=client -o yaml |
    kubectl apply --server-side -f -
)
```

Install both pinned Actions Runner Controller (ARC) charts:

```bash
arc_version=0.15.1
arc_charts=oci://ghcr.io/actions/actions-runner-controller-charts
helm upgrade --install arc "$arc_charts/gha-runner-scale-set-controller" \
  --namespace arc-systems --version "$arc_version" \
  --values deploy/github-runners/values-controller.yaml --wait
helm upgrade --install homelab-runner "$arc_charts/gha-runner-scale-set" \
  --namespace arc-runners --version "$arc_version" \
  --values deploy/github-runners/values-runner-scale-set.yaml --wait
kubectl -n arc-systems get pods
kubectl -n arc-runners get autoscalingrunnersets
```

Check that the controller and listener pods are running and `homelab-runner` appears under [Settings → Actions → Runners](https://github.com/gwkline/homelab/settings/actions/runners). There should be no idle runner pods. Then enable routing:

```bash
gh variable set HOMELAB_RUNNERS --repo gwkline/homelab --body true
```

Open a same-repo test PR and check the runner shown for each eligible job, and check that an approved, unmodified fork PR uses only `ubuntu-latest`. On the first image-producing `main` push, verify that the release `stage` uses the homelab, `publish` remains GitHub-hosted, and admission accepts the signed image. Watch `kubectl -n arc-runners get pods -w` for pods to disappear after their jobs.

## Isolation and capacity

- ARC registers one ephemeral runner pod per job and scales to zero while idle, with at most three pods. `homelab-batch` is low priority and never preempts other workloads. Each pod requests 8 GiB of ephemeral storage across runner and Docker, and their combined limit is 22 GiB. Local Docker layers and workspaces are discarded, not stored in a PVC. These limits do not reserve disk I/O bandwidth: lower `maxRunners` if the nodes show eviction, DiskPressure, or slower platform services.
- `e2e` and `image` talk over a pod-local socket to a privileged Docker-in-Docker sidecar; it is not the node's Docker socket. BuildKit and disposable test containers run inside that daemon; published ports are local to the shared pod network. The runner has no Kubernetes service-account token and the namespace denies ingress and allows only cluster DNS and public IPv4 egress, not regular pod traffic to cluster services, Postgres, LAN, or tailnet. These are mitigations, not a sandbox for untrusted code: DinD is privileged, shares the node kernel, and NetworkPolicy has [known enforcement limitations](../../docs/egress-policy.md#enforcement-and-the-start-up-window).
- GitHub OIDC can issue tokens to self-hosted jobs, so keyless Cosign is not inherently limited to GitHub-hosted runners. Nevertheless `publish` stays on `ubuntu-latest`: the homelab builds staged digests but does not hold the job's signing identity. New images are signed by `release.yaml@refs/heads/main`; [admission also accepts pre-cutover images signed by `ci.yaml`](../image-policy/README.md).

## What to measure

Using the provided baseline (10-run `main` median **124 s**, scoped checks about **43 s**, image commits **123–134 s** and **6–7 reported runner minutes**), compare ten comparable `main` pushes and split out scoped and image runs. Eligible jobs move off GitHub-hosted compute, but standard GitHub-hosted runners are already free for this public repo; usage moving is not a dollar saving. Faster local CPU or network may help, but scale-from-zero, per-pod tool setup, cold Docker layers and the three-job cap can make runs slower. After activation, measure queue and pod startup time, job and workflow wall time, hosted minutes, and node disk pressure. No latency improvement is assumed before measurements.

## Roll back

```bash
gh variable set HOMELAB_RUNNERS --repo gwkline/homelab --body false
```

This restores normal routing on new runs without contacting the cluster. It does not move existing queued jobs; cancel stuck runs after flipping the switch and start a fresh run (the manual **Run workflow** action on `main` does a full rebuild). To stop accepting jobs even from edited workflows, unregister the scale set by uninstalling it while the controller is still running:

```bash
helm uninstall homelab-runner --namespace arc-runners --wait
```

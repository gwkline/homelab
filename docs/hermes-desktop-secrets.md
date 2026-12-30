# Hermes desktop credentials: operator checklist

The [inventory](secrets-inventory.md#planned-hermes-desktop-credentials) names planned items and keys. The trial is outside the home bundle and deployer targets. Do not run a blanket apply: omit disabled or unprovisioned integrations from the applied selection. An optional pod Secret reference does not prevent ESO from fetching it, even with the gateway stopped.

## Gavin and Homelabby: inventory and provision

1. On the laptop, resolve the actual agent home and review **default and homelab separately**. Inspect skill/script Keychain lookups (such as `security find-generic-password` call sites, without executing them), config and `.env` variable names, provider settings, auth stores, and platform adapters. Record references and dependent skill names only, not file contents or lookup output. Classify each entry as portable, requiring headless reauthorization, laptop-only, or unused. Record the specific excluded skill and expected loss of function; disable it server-side. Do not copy the Keychain, browser/CLI auth databases, or entire `.env` files.
2. Verify that the approved items exist in the isolated vault before selecting their ExternalSecrets. For Photon, Gavin provisions `photon-project/{project_id,token,allowed_users,home_channel}` in that vault. ESO delivers these through `hermes-photon` to the trial's `prepare-state` init container, scoped to `default` as the [verified laptop receiving profile](hermes-desktop-plan.md#webapp-sign-in-and-phone-path). Keep the allowlist and home-channel values private along with the credentials. To opt into `homelab` with Gavin's approval, set `PHOTON_PROFILE=homelab` and rename all four `DEFAULT_PHOTON_*` bindings to `HOMELAB_PHOTON_*` in the reviewed selection; never add a second set of bindings. Neither `discord-bot-homelabby/token` nor `discord-bot-jarvis/token` is wired into the trial. Confirm each bot's intended profile with Gavin before adding a binding; use distinct Secrets and profile-specific delivery.
3. Confirm which profile may use `openrouter/token-hermes`. The two candidate Secrets are delivered separately, but contain the same token if both are selected; do not select both without explicit approval. Direct Anthropic, OpenAI and GitHub items are intentionally new per-profile credentials: provision only where needed and minimize GitHub scopes. The private Console API bearer ExternalSecret is omitted until separately approved and provisioned; don't rotate or overwrite the existing `agents` Secret. Keep backup credentials for backup and restore jobs only; confirm destinations, scope and ownership before Phase 3. Review any new reference not in the inventory before proceeding.
4. Gavin creates and fills only approved items in the dedicated `hermes-desktop` 1Password vault. Use the documented item and field labels exactly, with no incidental whitespace in token values. Provision one separate read-only vault service account. The operator delivers its token via the approved protected bootstrap process to `external-secrets/onepassword-hermes-desktop-service-account`; never use command-line arguments, client-side apply, Git, or a shared service account for a token. No credential values leave the protected entry and delivery paths.

## Dry run and resolution are separate checks

1. Render locally with `KUBECONFIG=~/kubeconfig-homelab kubectl kustomize deploy/hermes/trial/desktop`. Select only the store and ExternalSecrets for approved integrations. In the authorized window and after the namespace and ESO CRDs exist, have the operator run `KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side --dry-run=server -f reviewed-selection.yaml` (replace the placeholder with the selected manifest path). This checks admission only; it does **not** fetch anything from 1Password or create a Secret.
2. Rehearse actual resolution in an isolated cluster using fixture-only credentials and a test vault/service account scoped to that vault. Keep the same object names and field shape; never point a fixture at the real vault. Reconcile the reviewed store and selected ExternalSecrets, check `Ready=True` and a fresh sync on each selected object, then start a disposable fixture pod with non-optional `secretKeyRef` entries for exactly those keys. The canary reports pass/fail only, checks that each selected value is nonempty, makes no outbound calls, and never prints environment variables or Secret data. Confirm a missing item/key fails reconciliation or blocks the pod. Remove the fixture objects and revoke the fixture service account when finished.
3. In the separately approved activation window, repeat the readiness and nonempty-key checks against the approved real items without printing values. Use per-profile protected delivery for profile-specific credentials, not gateway-wide exports; give the Discord and Photon references only to their selected profiles and keep restic credentials out of the gateway. Exercise only authorized login or health checks. If a selected key fails, stop before cutover; fix the pointer or 1Password item with Gavin rather than copying a value out of the laptop. Restart environment-based consumers after rotation and recheck readiness.

## Opt-in protected Console API

One personal Codex OAuth grant was verified for both `default` and `homelab` through the supported fallback, without copying the auth store. That grant is unrelated to the private Console API bearer; do not project it via ESO.

1. **Without approval, render only.** From the repository root, run `KUBECONFIG=/dev/null kubectl kustomize deploy/hermes/trial/protected-api`. The selection contains exactly two `ExternalSecret` objects and is not included in the home or trial render. Run the synthetic regression checks with `npm run test:ci-scripts -- scripts/ci/hermes-desktop-credentials.test.ts`.
2. **Only in Gavin's approved activation window:** Have the owner provision the same new desktop-only bearer in `hermes-desktop` vault item `hermes-console-api/token` and `homelab` vault item `hermes-desktop-console-api/token`, through the protected 1Password process. Do not use the legacy bearer or Webapp token. Verify the ESO CRDs, both namespaces and both store definitions. If the isolated store has not been admitted, bootstrap its dedicated read-only service account as above and use the following local selection (Mike Farah `yq` v4). Review the one-object file, server-dry-run it and apply that file alone. Both stores must be Ready before applying the pair. Do not change either store's vault or namespace permissions.

   ```sh
   KUBECONFIG=/dev/null kubectl kustomize deploy/hermes/trial/desktop |
     yq 'select(.kind == "ClusterSecretStore" and .metadata.name == "onepassword-hermes-desktop")' > desktop-store-selection.yaml
   ```

3. Review the two-object render against the [inventory](secrets-inventory.md#opt-in-hermes-desktop-protected-api). Run the server dry-run, then apply the same reviewed file only after approval. Do not apply the entire desktop trial or the home bundle.

   ```sh
   KUBECONFIG=/dev/null kubectl kustomize deploy/hermes/trial/protected-api > protected-api-selection.yaml
   KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side --dry-run=server -f protected-api-selection.yaml
   # Only after explicit approval of the selection:
   KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f protected-api-selection.yaml
   ```

4. Check each ExternalSecret reports `Ready=True` and a fresh sync. Confirm only the presence of each nonempty `token` key (each command must print `present`); never dump a Secret or decode a value to the terminal.

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop wait --for=condition=Ready externalsecret/hermes-console-api --timeout=120s
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents wait --for=condition=Ready externalsecret/hermes-desktop-console-api --timeout=120s
   KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop get secret hermes-console-api -o go-template='{{if index .data "token"}}present{{end}}{{"\n"}}'
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get secret hermes-desktop-console-api -o go-template='{{if index .data "token"}}present{{end}}{{"\n"}}'
   ```

5. Start or restart the desktop pod only after the [cutover start gates](runbook-hermes-desktop-cutover.md#2-verify-the-desktop-and-repoint-clients) pass so `prepare-state` reads the optional Secret. Before repointing Console Actions, use the approved operator path to run a read-only auth probe. Port-forward `service/hermes-desktop-api` on loopback only (in a separate terminal), then run the Bash probe below with shell tracing off. It checks that the endpoint denies both missing and invalid bearers and returns session JSON only with the Console Actions bearer. It reports pass/fail only and never follows redirects or displays session data. This does not verify NetworkPolicy.

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop port-forward --address 127.0.0.1 service/hermes-desktop-api 18642:8642
   ```

   ```bash
   bash <<'BASH'
     set +x
     set -o pipefail
     if KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get secret hermes-desktop-console-api -o jsonpath='{.data.token}' |
       python3 -c '
   import base64
   import http.client
   import json
   import re
   import secrets
   import sys

   def is_session(row):
       return (
           isinstance(row, dict)
           and isinstance(row.get("id"), str)
           and re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", row["id"]) is not None
           and isinstance(row.get("source"), str)
           and type(row.get("started_at")) in (int, float)
           and 0 <= row["started_at"] < 253_402_300_800
       )

   def check(token=None, *, expect_sessions=False):
       conn = http.client.HTTPConnection("127.0.0.1", 18642, timeout=5)
       try:
           headers = {"Accept": "application/json"}
           if token is not None:
               headers["Authorization"] = "Bearer " + token
           conn.request("GET", "/api/sessions?limit=1", headers=headers)
           response = conn.getresponse()
           if not expect_sessions:
               return response.status in (401, 403)
           if response.status != 200:
               return False
           body = json.load(response)
           return (
               isinstance(body, dict)
               and isinstance(body.get("data"), list)
               and all(is_session(row) for row in body["data"])
           )
       finally:
           conn.close()

   try:
       token = base64.b64decode(sys.stdin.buffer.read(), validate=True).decode("ascii")
       invalid = secrets.token_urlsafe(32)
       passed = bool(token.strip()) and invalid != token and (
           check() and check(invalid) and check(token, expect_sessions=True)
       )
   except Exception:
       passed = False
   sys.exit(0 if passed else 1)
   '
     then
       printf '%s\n' 'Protected API probe: PASS'
     else
       printf '%s\n' 'Protected API probe: FAIL'
       exit 1
     fi
   BASH
   ```

   Stop the tunnel after the probe. On failure or mismatch, stop before any Console Actions switch. Reconcile ESO readiness and the two vault items privately; do not substitute the legacy bearer.

6. **Separate Console Actions switch:** Only once the desktop probe passes and the separate egress rule is live and verified, set `CONSOLE_HERMES_URL=http://hermes-desktop-api.hermes-desktop.svc.cluster.local:8642` and `CONSOLE_HERMES_API_KEY` from `agents/hermes-desktop-console-api` key `token` in the same approved `agents/console-actions` rollout. Use a non-optional key reference for that switch. Do not bind this Secret to other Console workloads. Verify authenticated requests through Console Actions in the cutover window. If a gate fails, restore the recorded legacy URL setting and `agents/hermes-console-api` reference together and follow the [existing rollback](runbook-hermes-desktop-cutover.md#5-close-the-window-or-roll-back); do not overwrite or delete the legacy Secret.

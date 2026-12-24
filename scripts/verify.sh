#!/usr/bin/env bash
# Repo static checks; CI's `validate` job runs this. It does not cover the
# `check` job (ultracite, oxfmt, typecheck), the general unit or shell fixture
# suites, or the Console runtime e2e.
#
# Usage: ./scripts/verify.sh
# Needs bash, git, shellcheck, kubectl, jq, openssl and gitleaks, plus Node 24
# and `npm ci` for the TypeScript gates and personal-skills fixtures.
# actionlint, zizmor and hadolint are skipped when absent, except in CI,
# which installs every tool at a pinned version with scripts/install-ci-tools.sh.
set -euo pipefail

cd "$(dirname "$0")/.."

fail() { echo "FAIL: $1" >&2; exit 1; }

# optional_tool <name>: true when installed; outside CI a missing tool skips
# its check.
optional_tool() {
  command -v "$1" >/dev/null 2>&1 && return 0
  [[ -z "${CI:-}" ]] || fail "$1 not installed (scripts/install-ci-tools.sh)"
  echo "  SKIP: $1 not installed"
  return 1
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
jobs="${VERIFY_JOBS:-$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
owner="$(git remote get-url origin | sed -E 's#.*[:/]([^/]+)/[^/]+(\.git)?$#\1#')"

check_shellcheck() {
  echo "==> shellcheck ($(git ls-files '*.sh' | wc -l | tr -d ' ') scripts)"
  # Every tracked script. Sourced libraries without a shebang declare
  # `# shellcheck shell=sh`.
  git ls-files -z '*.sh' | xargs -0 -P "$jobs" -n 16 shellcheck -S warning || fail 'shell script lint'
}

check_static() {
  echo '==> TypeScript gates (self-tested)'
  # The allowed dependency directions from docs/console/architecture.md and the
  # anti-slop rules, each proven against deliberate fixture violations on every
  # run. The anti-slop gate parses through `typescript-api`; CI's validate job
  # installs the workspace dependencies before this script, and its check job
  # runs the same gate in `npm run lint`.
  node scripts/boundaries.mjs >"$work/ts-boundaries.log" 2>&1 &
  local p_boundaries=$!
  # A workspace whose package.json gained a dependency after the last
  # npm install passes npm ci locally through hoisting and fails only in
  # a clean CI install — twice now. This compares every workspace's
  # declared dependency sets against its lockfile entry.
  node scripts/lock-sync.mjs >"$work/ts-lock-sync.log" 2>&1 &
  local p_lock=$!
  local p_slop=""
  if [[ -d node_modules/typescript-api ]]; then
    node scripts/ts-slop.mjs >"$work/ts-slop.log" 2>&1 &
    p_slop=$!
  fi
  local rc=0
  wait "$p_boundaries" || rc=$?
  cat "$work/ts-boundaries.log"
  ((rc == 0)) || fail 'package boundary gate'
  rc=0
  wait "$p_lock" || rc=$?
  cat "$work/ts-lock-sync.log"
  ((rc == 0)) || fail 'lockfile completeness gate'
  if [[ -n "$p_slop" ]]; then
    rc=0
    wait "$p_slop" || rc=$?
    cat "$work/ts-slop.log"
    ((rc == 0)) || fail 'anti-slop gate'
  else
    echo '  SKIP: anti-slop gate (run npm ci; the check job runs it too)'
  fi

  echo '==> hadolint (Dockerfiles)'
  if optional_tool hadolint; then
    git ls-files -z '*Dockerfile' | xargs -0 hadolint --config .hadolint.yaml || fail 'Dockerfile lint'
  fi

  echo '==> actionlint (workflows)'
  if optional_tool actionlint; then
    actionlint || fail 'workflow lint'
  fi

  echo '==> zizmor (workflow security)'
  if optional_tool zizmor; then
    zizmor --offline --quiet .github/workflows || fail 'workflow security lint'
  fi

  echo '==> kustomize layout'
  # One base per component at deploy/<component>/base (CONTRIBUTING.md), plus
  # shared Components in deploy/components. Every base takes the common labels
  # from deploy/components/labels.
  while IFS= read -r k; do
    [[ "$k" =~ ^deploy/components/[^/]+/kustomization\.yaml$ ]] && continue
    if [[ "$k" =~ ^deploy/[^/]+/base/kustomization\.yaml$ ]]; then
      grep -qx '  - ../../components/labels' "$k" || fail "$k does not include deploy/components/labels"
      continue
    fi
    # Explicit opt-in trials are separate entry points, not canonical component
    # bases. Keep their two-level shape narrow and render each one below.
    [[ "$k" =~ ^deploy/console/trial(/(egress-opt-in|photos))?/kustomization\.yaml$ ]] ||
      fail "kustomization outside deploy/<component>/base or Console trial: $k"
  done < <(git ls-files -- 'deploy/*kustomization.yaml')

  echo '==> factory CronJob schedule collision lint'
  if ! check_cronjob_schedule_collisions deploy/factory/base; then
    fail 'factory CronJob schedule collision (deploy/factory/base)'
  fi

  echo '==> no hard-coded personal tailnet DNS suffix'
  # The tailnet suffix is runtime config (deploy/tailscale/README.md), never
  # committed. `<tailnet>` placeholders and "e.g." examples are allowed.
  if grep -rnE '[a-z0-9][a-z0-9-]*\.ts\.net' scripts/ deploy/ apps/ bootstrap/ examples/ docs/ README.md \
      | grep -v '<tailnet>' | grep -viE 'e\.g\.|for example|never hard-coded' | grep .; then
    fail 'hard-coded tailnet DNS suffix committed'
  fi

  echo '==> no vendor IP ranges in NetworkPolicies'
  # Egress is public-internet-minus-private-ranges (docs/egress-policy.md): a
  # SaaS CIDR goes stale without notice. Only 0.0.0.0/0 and private/special
  # ranges may appear as an ipBlock cidr.
  if grep -rnE --include='*.yaml' --include='*.yml' 'cidr:' deploy/ | awk '
      {
        v = $0
        sub(/.*cidr:[[:space:]]*/, "", v)
        sub(/[[:space:],}#].*/, "", v)
        split(v, o, ".")
        ok = v == "0.0.0.0/0" || o[1] == 10 || o[1] == 127 \
          || (o[1] == 172 && o[2] >= 16 && o[2] <= 31) \
          || (o[1] == 192 && o[2] == 168) || (o[1] == 169 && o[2] == 254) \
          || (o[1] == 100 && o[2] >= 64 && o[2] <= 127)
        if (!ok) { print "  " $0; bad = 1 }
      }
      END { exit !bad }'; then
    fail 'vendor IP range in deploy/ (use public-minus-private egress)'
  fi

  echo '==> homelab image references match the published namespace'
  while IFS=: read -r file line; do
    [[ "$line" == *"ghcr.io/${owner}/homelab/"* ]] || fail "foreign image ref in ${file}: ${line}"
  done < <(grep -rnE 'image: ghcr\.io/[^/]+/homelab/' deploy/ apps/ examples/ scripts/ || true)
}

check_personal_skills() {
  echo '==> personal-skills fixture contract'
  npm --prefix tools/personal-skills test || fail 'personal-skills contract (run npm --prefix tools/personal-skills test)'
}

check_kustomize() {
  echo '==> kustomize builds'
  # Every base and the root (proves the core set renders with no duplicate
  # resource IDs). Renders are kept for the reference checks below.
  mkdir -p "$work/render"
  local -a k_dirs=() k_pids=()
  for d in deploy/*/base clusters/home deploy/*/trial deploy/*/trial/*; do
    [[ -f "$d/kustomization.yaml" ]] || continue
    k_dirs+=("$d")
  done
  for d in "${k_dirs[@]}"; do
    while (($(jobs -rp | wc -l) >= jobs)); do
      wait -n || true
    done
    kubectl kustomize "$d" >"$work/render/${d//\//_}.yaml" &
    k_pids+=("$!")
  done
  for i in "${!k_pids[@]}"; do
    wait "${k_pids[$i]}" || fail "kustomize build: ${k_dirs[$i]}"
  done

  echo '==> rendered references'
  # All renders as one JSON array. `kubectl label --local` is an offline
  # YAML-to-JSON converter here; the label it adds is never inspected.
  KUBECONFIG=/dev/null kubectl label --local -f "$work/render" verify=render -o json |
    jq -s . >"$work/rendered.json" || fail 'render YAML to JSON'
# rendered_check <jq filter>: prints one line per problem the filter emits.
rendered_check() {
  jq -r --arg homelab "ghcr.io/${owner}/homelab/" '
    def pod_template:
      if .kind == "CronJob" then .spec.jobTemplate.spec.template
      elif .kind == "Pod" then .
      elif (.kind | IN("Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job")) then .spec.template
      else empty end;
    def ns: .metadata.namespace // "default";
    def ref: "\(.kind)/\(.metadata.name) (\(ns))";
    [ '"$1"' ] | unique | .[] | "  \(.)"' "$work/rendered.json"
}
sa_problems="$(rendered_check '
  [.[] | select(.kind == "ServiceAccount") | "\(ns)/\(.metadata.name)"] as $sas
  | .[] | ref as $ref | ns as $ns
  | pod_template | .spec.serviceAccountName // empty
  | select(IN($sas[]; "\($ns)/\(.)") | not)
  | "\($ref): ServiceAccount \(.) is not in any rendered manifest"')"
if [[ -n "$sa_problems" ]]; then
  echo "$sa_problems"
  fail 'pod template references a missing ServiceAccount'
fi
profile_problems="$(rendered_check '
  [.[] | select(.kind == "NetworkPolicy") | ns as $ns | .spec.podSelector
    | (.matchLabels["factory.gwkline.io/profile"] // empty),
      (.matchExpressions[]? | select(.key == "factory.gwkline.io/profile" and .operator == "In") | .values[])
    | "\($ns)/\(.)"] as $selected
  | .[] | ref as $ref | ns as $ns
  | pod_template | .metadata.labels["factory.gwkline.io/profile"] // empty
  | select(IN($selected[]; "\($ns)/\(.)") | not)
  | "\($ref): no NetworkPolicy selects factory.gwkline.io/profile=\(.)"')"
if [[ -n "$profile_problems" ]]; then
  echo "$profile_problems"
  fail 'factory profile without its own NetworkPolicy'
fi
# A sandbox pod with its own, narrower egress policy (a factory profile or the
# orchestrators, which carry a component label instead of a profile) must be
# excluded from sandbox-egress-public-only: NetworkPolicies are additive, so
# the baseline would widen the narrower policy back to all-public.
egress_overlap_problems="$(rendered_check '
  def matchexpr($e; $labels):
    ($labels[$e.key] // null) as $v
    | if $e.operator == "In" then ($v != null and (($e.values // []) | index($v)) != null)
      elif $e.operator == "NotIn" then ($v == null or (($e.values // []) | index($v)) == null)
      elif $e.operator == "Exists" then ($v != null)
      elif $e.operator == "DoesNotExist" then ($v == null)
      else false end;
  def selects($sel; $labels):
    ([($sel.matchLabels // {}) | to_entries[]
        | { key: .key, operator: "In", values: [.value] }]
      + ($sel.matchExpressions // []))
    | all(.[]; matchexpr(.; $labels));
  def factory_policy:
    .spec.podSelector as $s
    | any(($s.matchLabels // {} | keys[]), ($s.matchExpressions // [])[].key;
        startswith("factory.gwkline.io/"));
  ([.[] | select(.kind == "NetworkPolicy" and ns == "sandbox"
      and ((.spec.policyTypes // []) | index("Egress")))] as $pol
  | [$pol[] | select(.metadata.name == "sandbox-egress-public-only")] as $general
  | [$pol[] | select(.metadata.name != "sandbox-egress-public-only" and factory_policy)] as $factory
  | .[] | ref as $ref | ns as $ns
  | select($ns == "sandbox")
  | pod_template | (.metadata.labels // {}) as $labels
  | select(any($general[]; selects(.spec.podSelector; $labels)))
  | select(any($factory[]; selects(.spec.podSelector; $labels)))
  | "\($ref): selected by both sandbox-egress-public-only and a factory egress policy")'
)"
if [[ -n "$egress_overlap_problems" ]]; then
  echo "$egress_overlap_problems"
  fail 'sandbox pod selected by both the baseline and a factory egress policy'
fi
# Admission does not verify third-party images, so the digest is their only
# integrity pin (docs/adr/adr-004-cosign-admission-verification.md).
digest_problems="$(rendered_check '
  .[] | select(.kind != "CustomResourceDefinition") | ref as $ref
  | .. | objects | .image?
  | if type == "string" then . elif type == "object" then .reference // empty else empty end
  | select(startswith($homelab) | not)
  | select(contains("@sha256:") | not)
  | "\($ref): \(.) is not pinned by digest"')"
if [[ -n "$digest_problems" ]]; then
  echo "$digest_problems"
  fail 'third-party image without a digest'
fi

echo '==> node IP replacement'
# deploy/policies/base/kube-api-egress.yaml carries a 127.0.0.1 placeholder
# that clusters/home/node replaces; a leftover means a policy lost its label or
# its [ClusterIP, node] rule shape.
if grep -n 'cidr: 127\.0\.0\.1/32' "$work/render/clusters_home.yaml"; then
  fail 'node IP placeholder left in the rendered NetworkPolicies'
fi
# The Console trial is rendered independently of clusters/home, so verify it
# applies the same source of truth rather than silently retaining an old IP.
node_ip="$(KUBECONFIG=/dev/null kubectl label --local -f clusters/home/node/node.yaml verify=render -o json | jq -r '.data.ip')"
console_api_cidr="$(KUBECONFIG=/dev/null kubectl label --local -f "$work/render/deploy_console_trial.yaml" verify=render -o json | jq -s -r '.[] | select(.kind == "NetworkPolicy" and .metadata.name == "console-kube-api") | .spec.egress[0].to[1].ipBlock.cidr')"
[[ -n "$node_ip" && "$console_api_cidr" == "$node_ip/32" ]] || fail 'Console trial API egress does not match the home node IP'

jq -e '
  [.[] | select(.kind == "CronJob" and .metadata.namespace == "agents" and .metadata.name == "deployer") | .spec]
  | length > 0 and all(.[];
      .schedule == "*/3 * * * *" and .concurrencyPolicy == "Forbid" and
      .startingDeadlineSeconds == 20 and .jobTemplate.spec.activeDeadlineSeconds == 210)
' "$work/rendered.json" >/dev/null || fail 'deployer cadence and Job deadlines'

echo '==> tailscale exposure declares hostname + required tags'
jq -e -L scripts '
  include "tailnet";
  [.[] | select(tailnet_valid | not) | "\(.kind)/\(.metadata.namespace)/\(.metadata.name)"]
  | unique | if length == 0 then true else error(join(", ")) end
' "$work/rendered.json" >/dev/null || fail 'unexpected tailnet exposure'
}

check_kustomize_contracts() {
  echo '==> Console Knowledge access and Tailnet exposure contracts'
  local knowledge=policies/tests/console-knowledge.test.ts
  local exposure=tailscale/tests/exposure.test.ts
  [[ -f "deploy/$knowledge" ]] || fail "missing contract: deploy/$knowledge"
  [[ -f "deploy/$exposure" ]] || fail "missing contract: deploy/$exposure"
  ./node_modules/.bin/vitest run --root deploy "$knowledge" "$exposure"
}

check_deployer() {
  if [[ "${VERIFY_DEPLOYER:-true}" == "false" ]]; then
    echo '  SKIP: deployer tests (no relevant changes)'
    return 0
  fi
  echo '==> deployer tests'
  node --test deploy/deployer/tests/*.test.ts
}

# Two factory CronJobs whose schedules expand to the same minute/hour pattern
# hit the GitHub API at the same instant; fail on any such pair.
trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s\n' "$s"
}
# Expand one cron field ('*', '*/n', 'a', 'a/n', 'a-b', 'a-b/n') into a sorted
# space-separated integer set. Returns 1 on anything unparseable.
expand_cron_field() {
  local field="$1" lo="$2" hi="$3" part range step start end n
  local -a parts=() out=()
  IFS=',' read -ra parts <<< "$field"
  for part in "${parts[@]}"; do
    step=1
    range="$part"
    if [[ "$part" == */* ]]; then
      range="${part%%/*}"
      step="${part#*/}"
      if [[ ! "$step" =~ ^[0-9]+$ ]] || (( 10#$step == 0 )); then return 1; fi
      step=$((10#$step))
    fi
    if [[ "$range" == '*' ]]; then
      start="$lo"
      end="$hi"
    elif [[ "$range" =~ ^([0-9]+)-([0-9]+)$ ]]; then
      start=$((10#${BASH_REMATCH[1]}))
      end=$((10#${BASH_REMATCH[2]}))
    elif [[ "$range" =~ ^[0-9]+$ ]]; then
      start=$((10#$range))
      if [[ "$part" == */* ]]; then end="$hi"; else end="$start"; fi
    else
      return 1
    fi
    if (( start < lo || end > hi || start > end )); then return 1; fi
    for (( n = start; n <= end; n += step )); do
      out+=("$n")
    done
  done
  ((${#out[@]})) || return 1
  printf '%s\n' "${out[@]}" | sort -nu | tr '\n' ' '
}
# Fail when two CronJobs under $1 declare spec.schedule values that expand to
# the same minute/hour pattern (they would fire at exactly the same times).
check_cronjob_schedule_collisions() {
  local dir="$1" file line val kind doc_name sched mset hset key m h dom mon dow extra
  local -a key_keys=() key_owners=()
  local idx
  for file in "$dir"/*.yaml; do
    [[ -f "$file" ]] || continue
    kind=''
    doc_name=''
    sched=''
    while IFS= read -r line || [[ -n "$line" ]]; do
      case "$line" in
        '---'*)
          kind='' doc_name='' sched=''
          continue
          ;;
        kind:*)
          if [[ "$line" =~ ^kind:[[:space:]]*CronJob[[:space:]]*$ ]]; then
            kind='CronJob'
          fi
          continue
          ;;
      esac
      [[ "$kind" == 'CronJob' ]] || continue
      case "$line" in
        '  name:'*)
          if [[ -z "$doc_name" ]]; then
            doc_name="$(trim "${line#*:}")"
          fi
          ;;
        '  schedule:'*)
          if [[ -z "$sched" ]]; then
            sched='seen'
            val="$(trim "${line#*:}")"
            case "$val" in
              '"'*) val="${val#\"}" ; val="${val%%\"*}" ;;
              "'"*) val="${val#\'}" ; val="${val%%\'*}" ;;
              *'#'*) val="${val%%#*}" ; val="$(trim "$val")" ;;
            esac
            [[ -n "$val" ]] || continue
            read -r m h dom mon dow extra <<< "$val"
            key="RAW:${val}"
            if [[ -z "$extra" && -n "${m:-}" && -n "${h:-}" ]] \
               && mset="$(expand_cron_field "$m" 0 59)" \
               && hset="$(expand_cron_field "$h" 0 23)"; then
              key="M[${mset}]H[${hset}]${dom}|${mon}|${dow}"
            fi
            idx=-1
            for i in "${!key_keys[@]}"; do
              if [[ "${key_keys[$i]}" == "$key" ]]; then idx="$i"; break; fi
            done
            if (( idx >= 0 )); then
              {
                echo "  CronJob schedule collision — identical minute/hour pattern: ${key}"
                echo "    first:  ${key_owners[$idx]}"
                echo "    second: ${file}: ${doc_name:-<unnamed>} (schedule: \"${val}\")"
              } >&2
              return 1
            fi
            key_keys+=("$key")
            key_owners+=("${file}: ${doc_name:-<unnamed>} (schedule: \"${val}\")")
          fi
          ;;
      esac
    done < "$file"
  done
  return 0
}

check_gitleaks() {
  echo '==> gitleaks rules catch the credential formats this repo handles'
  # One synthetic token per rule, named by rule ID and built at run time so no
  # tracked file carries one.
  rand() { openssl rand -base64 600 | tr -dc 'A-Za-z0-9' | cut -c "1-$1"; }
  mkdir -p "$work/canary"
  printf 'ops_eyJ%s\n' "$(rand 300)" >"$work/canary/1password-service-account-token"
  printf 'ghs_%s\n' "$(rand 36)" >"$work/canary/github-app-token"
  printf 'sk-or-v1-%s\n' "$(openssl rand -hex 32)" >"$work/canary/openrouter-api-key"
  printf 'sk-ant-oat01-%sAA\n' "$(rand 93)" >"$work/canary/anthropic-oauth-token"
  printf 'tskey-client-k%sCNTRL-%s\n' "$(rand 12)" "$(rand 33)" >"$work/canary/tailscale-key"
  local -a c_rules=() c_pids=()
  for f in "$work/canary"/*; do
    c_rules+=("$(basename "$f")")
    gitleaks dir --config .gitleaks.toml --enable-rule "$(basename "$f")" --no-banner --log-level error \
      --exit-code 42 "$f" >/dev/null &
    c_pids+=("$!")
  done
  for i in "${!c_pids[@]}"; do
    local rc=0
    wait "${c_pids[$i]}" || rc=$?
    [[ "$rc" == 42 ]] || fail "gitleaks rule ${c_rules[$i]} does not flag its format (exit $rc)"
  done

  echo '==> secret scan (gitleaks, working tree)'
  # Tracked and untracked-but-not-ignored files, copied out so node_modules and
  # other ignored output stay out of the scan. CI also scans mainline history.
  local repo="$PWD"
  mkdir -p "$work/tree"
  git ls-files -z --cached --others --exclude-standard \
    | while IFS= read -r -d '' f; do if [[ -f "$f" ]]; then printf '%s\0' "$f"; fi; done \
    | tar --null -T - -cf - | tar -xf - -C "$work/tree"
  (cd "$work/tree" && gitleaks dir --config "$repo/.gitleaks.toml" --no-banner --no-color --redact -v --log-level warn .) \
    || fail 'secret-looking string in working tree'
}

check_shellcheck >"$work/out-shellcheck.log" 2>&1 &
p_sc=$!
check_static >"$work/out-static.log" 2>&1 &
p_st=$!
check_personal_skills >"$work/out-personal-skills.log" 2>&1 &
p_ps=$!
check_kustomize >"$work/out-kustomize.log" 2>&1 &
p_ku=$!
check_kustomize_contracts >"$work/out-kustomize-contracts.log" 2>&1 &
p_kc=$!
check_deployer >"$work/out-deployer.log" 2>&1 &
p_de=$!
check_gitleaks >"$work/out-gitleaks.log" 2>&1 &
p_gl=$!

failed=0
for entry in "shellcheck:$p_sc" "static:$p_st" "personal-skills:$p_ps" "kustomize:$p_ku" \
    "kustomize-contracts:$p_kc" "deployer:$p_de" "gitleaks:$p_gl"; do
  name="${entry%%:*}"
  pid="${entry#*:}"
  rc=0
  wait "$pid" || rc=$?
  cat "$work/out-${name}.log"
  if ((rc != 0)); then
    failed=1
  fi
done
((failed == 0)) || exit 1

echo 'ALL CHECKS PASSED'

#!/bin/sh
# Offline tests for deploy/deployer/base/lib.sh: which commit gets deployed,
# which image build each workload gets, and how the rendered stream is filtered.
set -eu

lib="$(cd "$(dirname "$0")/../base" && pwd)/lib.sh"
# shellcheck source=deploy/deployer/base/lib.sh
. "$lib"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

cat >"$tmp/workload.json" <<'EOF'
{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"app","namespace":"agents"},"spec":{"replicas":1,"template":{"metadata":{},"spec":{"containers":[{"name":"app","image":"app:v1"}]}}}}
{"kind":"CronJob","metadata":{"name":"untracked"}}
EOF
deployer_objects first <"$tmp/workload.json" >"$tmp/pinned.json"
jq -e '.items[0].metadata.annotations["deployer.homelab/revision"] == "first" and .items[1].metadata.annotations == null' "$tmp/pinned.json" >/dev/null
jq '.items[0] | .metadata += {resourceVersion:"1",uid:"test-app"}' "$tmp/pinned.json" >"$tmp/current.json"
good_rollout_patch first 2026-01-01T00:00:00Z <"$tmp/current.json" >"$tmp/good.json"
jq -s '.[0] * .[1] | .metadata.annotations["deployer.homelab/revision"] = "second" |
  .spec.template.spec.containers[0].image = "app:v2"' "$tmp/current.json" "$tmp/good.json" >"$tmp/new.json"
good_rollout_patch second 2026-01-02T00:00:00Z <"$tmp/new.json" >"$tmp/promoted.json"
jq -e '.metadata.annotations["deployer.homelab/history"] | fromjson |
  .good.revision == "second" and .previous.template.spec.containers[0].image == "app:v1"' "$tmp/promoted.json" >/dev/null
jq -s '.[0] * .[1] | .metadata.annotations["deployer.homelab/revision"] = "third" |
  .spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"] = "now"' "$tmp/new.json" "$tmp/promoted.json" >"$tmp/unchanged.json"
good_rollout_patch third 2026-01-03T00:00:00Z <"$tmp/unchanged.json" |
  jq -e '.metadata.annotations | .["deployer.homelab/synced-at"] == "2026-01-03T00:00:00Z" and
    (.["deployer.homelab/history"] | fromjson | .good.revision == "second" and .previous.revision == "first")' >/dev/null
if good_rollout_patch stale 2026-01-04T00:00:00Z <"$tmp/unchanged.json"; then
  fail 'recorded a rollout for a stale revision'
fi
request='{"id":"request","app":{"uid":"test-app"},"previous":{"revision":"first","at":"2026-01-01T00:00:00Z"}}'
jq '.spec.replicas = 3 | .spec.progressDeadlineSeconds = 600' "$tmp/unchanged.json" |
  rollback_manifest "$request" |
  jq -e '.spec.template.spec.containers[0].image == "app:v1" and .spec.replicas == 3 and
    .spec.progressDeadlineSeconds == null and .metadata.resourceVersion == "1" and .metadata.uid == "test-app" and
    (.metadata.annotations | .["deployer.homelab/revision"] == "first" and
    .["deployer.homelab/rollback-id"] == "request" and .["deployer.homelab/history"] == null)' >/dev/null
jq '.metadata.generation = 4 |
  .metadata.annotations["deployer.homelab/rollback-id"] = "request" |
  .metadata.annotations["deployer.homelab/revision"] = "first" |
  .spec.template = (.metadata.annotations["deployer.homelab/history"] | fromjson | .previous.template)' "$tmp/unchanged.json" >"$tmp/restored.json"
confirmed_rollback_patch "$request" 4 <"$tmp/restored.json" |
  jq -e '.metadata.annotations["deployer.homelab/history"] | fromjson |
    .good.revision == "first" and .previous.revision == "second"' >/dev/null
if confirmed_rollback_patch "$request" 5 <"$tmp/restored.json"; then
  fail 'recorded rollback confirmation for a different rollout generation'
fi
if jq '.spec.template.spec.containers[0].env = [{name:"EXTERNAL",value:"kept"}]' "$tmp/restored.json" |
  confirmed_rollback_patch "$request" 4; then
  fail 'confirmed a rollback with unrelated settings not in the recorded template'
fi
if rollback_manifest "$(printf '%s' "$request" | jq '.app.uid = "replacement"')" <"$tmp/unchanged.json"; then
  fail 'allowed rollback of a replacement workload'
fi
if rollback_manifest "$(printf '%s' "$request" | jq '.previous.at = "stale"')" <"$tmp/unchanged.json"; then
  fail 'allowed rollback to stale history'
fi

pods=$(jq -nc '
  def pod($name; $owner; $rev; $ready):
    {metadata:{name:$name,uid:"pod-uid",resourceVersion:"12",
      labels:{"controller-revision-hash":$rev},
      ownerReferences:[{controller:true,kind:"StatefulSet",uid:$owner}]},
     status:{conditions:[{type:"Ready",status:$ready}]}};
  {items:[pod("stuck";"app";"bad";"False"), pod("ready";"app";"bad";"True"),
    pod("restored";"app";"good";"False"), pod("unrelated";"other";"bad";"False")]}
')
victims=$(printf '%s' "$pods" | stateful_rollback_pods app good)
[ "$victims" = "$(printf 'stuck\tpod-uid\t12')" ] || fail 'picked the wrong StatefulSet rollback pods'
victims=$(printf '%s' "$pods" | stateful_rollback_pods missing good)
[ -z "$victims" ] || fail 'picked pods for an unknown StatefulSet'

(
  kubectl() {
    jq -e '.preconditions == {uid:"pod-uid", resourceVersion:"12"}' >/dev/null || return 1
    printf 'Error from server (%s): fixture\n' "$status" >&2
    return 1
  }
  status=NotFound
  delete_stateful_rollback_pod agents stuck pod-uid 12
  status=Conflict
  count=0
  recover() {
    count=$((count + 1))
    if [ "$count" = 2 ]; then status=NotFound; fi
    delete_stateful_rollback_pod agents stuck pod-uid 12
  }
  retry_stateful_recovery recover
  [ "$count" = 2 ] || fail 'did not retry the stale deletion preconditions'
  status=Conflict
  result=0
  retry_stateful_recovery delete_stateful_rollback_pod agents stuck pod-uid 12 || result=$?
  [ "$result" = 2 ] || fail 'did not preserve the retryable conflict'
)

# expect WANT GOT WHAT
expect() {
  [ "$1" = "$2" ] || fail "$3: want '$1', got '$2'"
}

(
  kubectl() {
    [ "$1 $2" = '-n agents' ] || fail 'unexpected kubectl namespace'
    case "$3" in
      get)
        version=$(cat "$tmp/version")
        jq --arg version "$version" --arg scenario "$scenario" '
          .metadata.resourceVersion = $version | .metadata.generation = 1 |
          if $version != "3" then .
          elif $scenario == "generation" then .metadata.generation += 1
          elif $scenario == "uid" then .metadata.uid = "replacement"
          elif $scenario == "revision" then .metadata.annotations["deployer.homelab/revision"] = "other"
          else . end
        ' "$tmp/current.json"
        ;;
      rollout)
        expect 1 "$(cat "$tmp/version")" 'rollout is watched once'
        printf '2\n' >"$tmp/version"
        ;;
      patch)
        version=$(cat "$tmp/version")
        printf '%s\n' "$7" | jq -e --arg version "$version" '
          .metadata.resourceVersion == $version and
          (.metadata.annotations["deployer.homelab/history"] | fromjson | .good.revision == "first")
        ' >/dev/null || fail 'blessing patch did not use the current resourceVersion and revision'
        printf '%s\n' "$((version + 1))" >"$tmp/version"
        if [ "$scenario" = forbidden ]; then
          printf 'Error from server (Forbidden): fixture\n' >&2
          return 1
        fi
        if [ "$scenario" = success ] && [ "$version" = 3 ]; then
          printf 'deployment.apps/app patched\n'
          return 0
        fi
        printf 'Error from server (Conflict): fixture\n' >&2
        return 1
        ;;
      *) fail "unexpected kubectl command: $3" ;;
    esac
  }

  for scenario in success generation uid revision forbidden exhausted; do
    printf '1\n' >"$tmp/version"
    if sync_workload agents deployment/app first >"$tmp/sync.out" 2>"$tmp/sync.err"; then
      expect success "$scenario" 'only status churn allows a retry to bless'
    else
      [ "$scenario" != success ] || fail 'did not bless after a transient conflict'
    fi
    case "$scenario" in
      success) expect 4 "$(cat "$tmp/version")" 'blessing retries with the new version' ;;
      exhausted)
        expect 5 "$(cat "$tmp/version")" 'blessing stops after three conflicting patches'
        expect 'Error from server (Conflict): fixture' "$(cat "$tmp/sync.err")" 'blessing reports the last conflict'
        ;;
      *) expect 3 "$(cat "$tmp/version")" "blessing must not retry a patch after $scenario" ;;
    esac
  done
)

# Main, newest first. c5 is HEAD with CI still running, c4 failed, c3 passed,
# c2's run was cancelled before building, c1 passed. Full SHAs are 40 hex
# characters; the first 7 name the image tags.
c5=5555555aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
c4=4444444aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
c3=3333333aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
c2=2222222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
c1=1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
printf '%s\n' "$c5" "$c4" "$c3" "$c2" "$c1" >"$tmp/commits"

# The workflow-runs API response, trimmed to the fields ci_runs reads. c3 has
# a failed scheduled rebuild newer than its green push run.
cat >"$tmp/runs.json" <<EOF
{"total_count": 6, "workflow_runs": [
  {"head_sha": "$c5", "event": "push", "status": "in_progress", "conclusion": null},
  {"head_sha": "$c4", "event": "push", "status": "completed", "conclusion": "failure"},
  {"head_sha": "$c3", "event": "schedule", "status": "completed", "conclusion": "failure"},
  {"head_sha": "$c3", "event": "push", "status": "completed", "conclusion": "success"},
  {"head_sha": "$c2", "event": "push", "status": "completed", "conclusion": "cancelled"},
  {"head_sha": "$c1", "event": "push", "status": "completed", "conclusion": "success"}
]}
EOF
ci_runs <"$tmp/runs.json" >"$tmp/runs"
expect "$c5 in_progress none" "$(sed -n 1p "$tmp/runs")" 'ci_runs line for a running build'
expect 6 "$(wc -l <"$tmp/runs" | tr -d ' ')" 'ci_runs line count'

jq '.workflow_runs = [
  (.workflow_runs[0] + {event: "pull_request", status: "completed", conclusion: "failure"}),
  (.workflow_runs[0] + {event: "workflow_dispatch", status: "completed", conclusion: "success"}),
  .workflow_runs[3]
]' "$tmp/runs.json" >"$tmp/mixed-e2e.json"
ci_runs e2e <"$tmp/mixed-e2e.json" >"$tmp/mixed-e2e"
expect "$(printf '%s\n' "$c5 completed success" "$c3 completed success")" \
  "$(cat "$tmp/mixed-e2e")" 'E2E accepts manual and push runs, but not PR runs'

jq -c '.workflow_runs as $runs | .workflow_runs = [
  range(100) as $i | $runs[$i % ($runs | length)] + {display_title: ("x" * 12000)}
]' "$tmp/runs.json" >"$tmp/full-page.json"
(
  node() { sh -c 'ulimit -c 0 && kill -s SEGV "$$"'; }
  ci_runs <"$tmp/full-page.json" >"$tmp/full-page"
) || fail 'ci_runs could not parse a full page with a crashing Node runtime'
expect 100 "$(wc -l <"$tmp/full-page" | tr -d ' ')" 'ci_runs full page line count'
expect "$c3 completed success" "$(tail -n 1 "$tmp/full-page")" 'ci_runs preserves API order'
if printf '%s\n' '{"workflow_runs":[' | ci_runs >/dev/null 2>&1; then
  fail 'ci_runs accepted a truncated response'
fi

awk '$3 == "success" { print $1 }' "$tmp/runs" >"$tmp/green"

expect in_progress "$(ci_state "$c5" "$tmp/runs")" 'ci_state of a running build'
expect failure "$(ci_state "$c3" "$tmp/runs")" 'ci_state reports the newest run'
expect 'not started' "$(ci_state 0000000 "$tmp/runs")" 'ci_state of a commit with no run'
expect 3333333 "$(short "$c3")" 'short'

# With HEAD pending and its parent red, the newest green commit deploys.
expect "$c3" "$(newest_green "$tmp/commits" "$tmp/green")" 'newest_green skips pending and red commits'
printf '%s\n' "$c5" >"$tmp/green-head"
expect "$c5" "$(newest_green "$tmp/commits" "$tmp/green-head")" 'newest_green takes a green HEAD'
: >"$tmp/no-green"
if newest_green "$tmp/commits" "$tmp/no-green" >/dev/null; then
  fail 'newest_green succeeded with no green commit'
fi

printf '%s\n' "$c5" "$c3" "$c1" >"$tmp/ci-green"
printf '%s\n' "$c3 completed success" >"$tmp/older-e2e"
green_with_e2e "$tmp/ci-green" "$tmp/older-e2e" >"$tmp/deployable"
expect "$c3" "$(newest_green "$tmp/commits" "$tmp/deployable")" 'missing E2E run blocks a green HEAD'
for state in 'in_progress none' 'completed failure' 'completed cancelled'; do
  printf '%s\n' "$c5 $state" "$c5 completed success" "$c3 completed success" >"$tmp/e2e-runs"
  green_with_e2e "$tmp/ci-green" "$tmp/e2e-runs" >"$tmp/deployable"
  expect "$c3" "$(newest_green "$tmp/commits" "$tmp/deployable")" "newest E2E run blocks HEAD: $state"
done
printf '%s\n' "$c5 completed success" "$c4 completed success" >"$tmp/e2e-runs"
expect "$c5" "$(green_with_e2e "$tmp/ci-green" "$tmp/e2e-runs")" 'both CI and E2E must pass'
: >"$tmp/e2e-runs"
expect '' "$(green_with_e2e "$tmp/ci-green" "$tmp/e2e-runs")" 'an empty E2E page permits no deployments'

git init -q "$tmp/source"
mkdir -p "$tmp/source/deploy/demo/base" "$tmp/source/deploy/components/labels" "$tmp/source/models"
printf '%s\n' selected >"$tmp/source/deploy/demo/base/config"
printf '%s\n' labels >"$tmp/source/deploy/components/labels/config"
printf '%s\n' model >"$tmp/source/models/large"
git -C "$tmp/source" add -- deploy models
git -C "$tmp/source" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm selected
selected=$(git -C "$tmp/source" rev-parse HEAD)
printf '%s\n' newest >"$tmp/source/deploy/demo/base/config"
git -C "$tmp/source" -c user.name=fixture -c user.email=fixture@example.invalid commit -qam newest
git clone -q --no-checkout "$tmp/source" "$tmp/checkout"
(
  cd "$tmp/checkout"
  checkout_targets "$selected" 'deploy/demo/base Deployment'
  expect "$selected" "$(git rev-parse HEAD)" 'checkout_targets selects the green commit'
  expect selected "$(cat deploy/demo/base/config)" 'checkout_targets includes the target base'
  expect labels "$(cat deploy/components/labels/config)" 'checkout_targets includes shared components'
  [ ! -e models/large ] || fail 'checkout_targets materialized an unrelated file'
)

# build_tag at c3, per image.
# Rebuilt by c3 itself: its own build.
printf '%s\n' sha-5555555 sha-3333333 sha-1111111 >"$tmp/tags"
expect sha-3333333 "$(build_tag "$c3" "$tmp/commits" "$tmp/green" "$tmp/tags")" \
  'build_tag takes the deployed commit when it rebuilt the image'
# Not rebuilt by c3: the last green build before it. c4's and c5's builds are
# newer than the deployed commit, and c2 never went green, so all are skipped.
printf '%s\n' sha-5555555 sha-4444444 sha-2222222 sha-1111111 >"$tmp/tags"
expect sha-1111111 "$(build_tag "$c3" "$tmp/commits" "$tmp/green" "$tmp/tags")" \
  'build_tag falls back to the newest green build at or before the deployed commit'
# Only red or newer builds: nothing safe to deploy.
printf '%s\n' sha-5555555 sha-4444444 sha-2222222 >"$tmp/tags"
if build_tag "$c3" "$tmp/commits" "$tmp/green" "$tmp/tags" >/dev/null; then
  fail 'build_tag picked a build from a red or newer commit'
fi
: >"$tmp/no-tags"
if build_tag "$c3" "$tmp/commits" "$tmp/green" "$tmp/no-tags" >/dev/null; then
  fail 'build_tag succeeded with no tags'
fi

# A rendered stream as kubectl kustomize prints it: a ConfigMap whose data
# holds a kind: line, a Role, a CronJob, a Deployment and a StatefulSet.
cat >"$tmp/stream.yaml" <<'EOF'
apiVersion: v1
data:
  profile.json: |
    kind: NotTopLevel
    "image": "ghcr.io/gwkline/homelab/factory/worker:latest"
kind: ConfigMap
metadata:
  name: profile
  namespace: sandbox
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: role
  namespace: sandbox
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: job
  namespace: sandbox
spec:
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - image: ghcr.io/gwkline/homelab/worker:latest
              name: job
---
apiVersion: apps/v1
kind: Deployment
metadata:
  labels:
    name: not-the-name
  name: console
  namespace: agents
spec:
  template:
    metadata:
      name: pod
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: work-t3code
  namespace: work
EOF

select_kinds ConfigMap CronJob <"$tmp/stream.yaml" >"$tmp/selected.yaml"
expect 'ConfigMap/profile CronJob/job' \
  "$(awk '/^kind:/ { k = $2 } /^  name:/ { printf "%s%s/%s", sep, k, $2; sep = " " }' "$tmp/selected.yaml")" \
  'select_kinds documents'
grep -q 'kind: NotTopLevel' "$tmp/selected.yaml" || fail 'select_kinds cut a document short'
select_kinds Secret <"$tmp/stream.yaml" >"$tmp/none.yaml"
[ ! -s "$tmp/none.yaml" ] || fail 'select_kinds kept a kind it was not given'

workloads <"$tmp/stream.yaml" >"$tmp/workloads"
printf '%s\n' 'agents deployment/console' 'work statefulset/work-t3code' >"$tmp/want-workloads"
diff -u "$tmp/want-workloads" "$tmp/workloads" || fail 'workloads'

# pin_image rewrites one image everywhere, including inside ConfigMap data,
# and leaves an image whose name merely ends the same way alone.
pin_image ghcr.io/gwkline/homelab/factory/worker:latest sha256:aaa "$tmp/selected.yaml"
grep -q '"image": "ghcr.io/gwkline/homelab/factory/worker@sha256:aaa"' "$tmp/selected.yaml" ||
  fail 'pin_image missed the image in ConfigMap data'
grep -q 'image: ghcr.io/gwkline/homelab/worker:latest$' "$tmp/selected.yaml" ||
  fail 'pin_image rewrote a different image'

echo 'deploy.test.sh: ok'

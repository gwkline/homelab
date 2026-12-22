#!/bin/sh
# Functions for deploy.sh, sourced; tests/deploy.test.sh covers them offline.

# short SHA: the 7-character form CI tags images with (sha-<short>).
short() {
  printf '%.7s\n' "$1"
}

# ci_runs: reads the GitHub workflow-runs JSON on stdin and prints one line
# per run, newest first: "<head sha> <status> <conclusion>".
# For E2E, exclude PR runs from source branches that are also named main.
ci_runs() {
  jq -esj --arg workflow "${1:-ci}" '
    if length != 1 or (.[0].workflow_runs | type) != "array" then
      error("expected one workflow runs response")
    else
      .[0].workflow_runs
      | map(select($workflow != "e2e" or .event == "push" or .event == "workflow_dispatch")
          | "\(.head_sha) \(.status) \(.conclusion // "none")\n")
      | join("")
    end
  '
}

# ci_state SHA RUNS: the newest workflow run of SHA, as its conclusion or, while it
# runs, its status.
ci_state() {
  awk -v sha="$1" '
    $1 == sha { print ($2 == "completed" ? $3 : $2); found = 1; exit }
    END { if (!found) print "not started" }
  ' "$2"
}

# green_with_e2e GREEN E2E_RUNS: commits in GREEN whose newest E2E run passed.
# An absent run may not have been created yet, so it cannot permit deployment.
green_with_e2e() {
  awk '
    FILENAME == ARGV[1] {
      if (!($1 in passed)) passed[$1] = ($2 == "completed" && $3 == "success")
      next
    }
    passed[$1] { print $1 }
  ' "$2" "$1"
}

# newest_green COMMITS GREEN: the first commit in COMMITS (newest first) that
# GREEN lists. Fails if there is none.
newest_green() {
  awk '
    FILENAME == ARGV[1] { green[$1] = 1; next }
    $1 in green { print $1; found = 1; exit }
    END { exit !found }
  ' "$2" "$1"
}

# Include each base's local inputs and the shared Kustomize components.
checkout_targets() {
  printf '%s\n' "$2" | awk 'NF { print "/" $1 "/" } END { print "/deploy/components/" }' |
    git sparse-checkout set --no-cone --stdin || return 1
  git -c advice.detachedHead=false checkout -q "$1"
}

# build_tag SHA COMMITS GREEN TAGS: the image tag to deploy at SHA. That is
# sha-<short> of the newest commit at or before SHA in COMMITS (newest first)
# that GREEN lists and TAGS has a tag for. CI rebuilds an image only when its
# inputs changed since the last green run, so that build has SHA's inputs.
# Fails if there is none.
build_tag() {
  awk -v sha="$1" '
    FILENAME == ARGV[1] { green[$1] = 1; next }
    FILENAME == ARGV[2] { tags[$1] = 1; next }
    $1 == sha { reached = 1 }
    reached && ($1 in green) && (("sha-" substr($1, 1, 7)) in tags) {
      print "sha-" substr($1, 1, 7)
      found = 1
      exit
    }
    END { exit !found }
  ' "$3" "$4" "$2"
}

# select_kinds KIND...: the documents of the YAML stream on stdin whose
# top-level kind is one of KIND.
select_kinds() {
  awk -v kinds=" $* " '
    function flush() {
      if (index(kinds, " " kind " ")) printf "---\n%s", doc
      doc = ""
      kind = ""
    }
    /^---/ { flush(); next }
    /^kind:/ { kind = $2 }
    { doc = doc $0 "\n" }
    END { flush() }
  '
}

# workloads: "<namespace> <kind>/<name>" for each Deployment and StatefulSet
# in the YAML stream on stdin, as kubectl rollout status takes them.
workloads() {
  awk '
    function flush() {
      if (kind == "Deployment" || kind == "StatefulSet") print ns, tolower(kind) "/" name
      kind = ""
      name = ""
      ns = ""
    }
    /^---/ { flush(); next }
    /^[^ ]/ { meta = /^metadata:/ }
    /^kind:/ { kind = $2 }
    meta && /^  name:/ { name = $2 }
    meta && /^  namespace:/ { ns = $2 }
    END { flush() }
  '
}

deployer_objects() {
  jq -s --arg revision "$1" '
    {apiVersion: "v1", kind: "List", items: [
      .[] | (if .kind == "List" then .items[] else . end) |
      if .kind == "Deployment" or .kind == "StatefulSet" then
        (del(.spec.template, .status, .metadata.creationTimestamp) | tojson) as $intent |
        .metadata.annotations += {"deployer.homelab/revision": $revision, "deployer.homelab/intent": $intent}
      else . end
    ]}
  '
}

template_jq='def template:
  .spec.template | del(.metadata.annotations["kubectl.kubernetes.io/restartedAt"]) |
  if .metadata.annotations == {} then del(.metadata.annotations) else . end;'

good_rollout_patch() {
  jq -ec --arg revision "$1" --arg at "$2" '
    '"$template_jq"'
    .metadata as $meta |
    select($meta.annotations["deployer.homelab/revision"] == $revision) |
    ($meta.annotations["deployer.homelab/history"] // "{}" | fromjson) as $history |
    template as $template |
    (if $history.good.template == $template then $history
     else {good: {revision: $revision, at: $at, template: $template}, previous: $history.good}
     end) as $next |
    {metadata: {resourceVersion: $meta.resourceVersion, annotations: {
      "deployer.homelab/history": ($next | tojson),
      "deployer.homelab/synced-at": $at
    }}}
  '
}

rollback_manifest() {
  jq -ec --argjson request "$1" '
    '"$template_jq"'
    def keep_live($desired):
      if type == "object" and ($desired | type) == "object" then
        with_entries(select(.key as $key | $desired | has($key)) |
          .key as $key | .value |= keep_live($desired[$key]))
      else . end;
    .metadata as $meta |
    select($meta.uid == $request.app.uid and $meta.annotations["deployer.homelab/revision"] != null and
      .spec.paused != true and .spec.updateStrategy.type != "OnDelete") |
    ($meta.annotations["deployer.homelab/history"] | fromjson) as $history |
    (if template == $history.good.template then $history.previous else $history.good end) as $prior |
    select($prior.revision == $request.previous.revision and $prior.at == $request.previous.at and
      ($prior.template.spec | type) == "object") |
    $meta.annotations["deployer.homelab/intent"] as $intent |
    ($intent | fromjson) as $desired |
    select($desired.apiVersion == .apiVersion and $desired.kind == .kind and
      $desired.metadata.name == $meta.name and ($desired.metadata.namespace // "default") == $meta.namespace) |
    keep_live($desired) |
    .spec.template = $prior.template |
    .metadata += {uid: $meta.uid, resourceVersion: $meta.resourceVersion} |
    .metadata.annotations += {"deployer.homelab/revision": $prior.revision,
      "deployer.homelab/rollback-id": $request.id, "deployer.homelab/intent": $intent}
  '
}

confirmed_rollback_patch() {
  jq -ec --argjson request "$1" --argjson generation "$2" '
    '"$template_jq"'
    .metadata as $meta |
    select($meta.uid == $request.app.uid and $meta.generation == $generation and
      $meta.annotations["deployer.homelab/rollback-id"] == $request.id and
      $meta.annotations["deployer.homelab/revision"] == $request.previous.revision) |
    ($meta.annotations["deployer.homelab/history"] | fromjson) as $history |
    template as $template |
    (if $history.good.template == $template then $history
     elif $history.previous.template == $template then {good: $history.previous, previous: $history.good}
     else empty end) as $next |
    select($next.good.revision == $request.previous.revision and $next.good.at == $request.previous.at) |
    {metadata: {resourceVersion: $meta.resourceVersion, annotations: {
      "deployer.homelab/history": ($next | tojson)
    }}}
  '
}

stateful_rollback_pods() {
  jq -er --arg uid "$1" --arg revision "$2" '
    [.items[] |
    select(.metadata.labels["controller-revision-hash"] != null and
      .metadata.labels["controller-revision-hash"] != $revision and
      any(.metadata.ownerReferences[]?; .controller == true and .kind == "StatefulSet" and .uid == $uid) and
      .metadata.deletionTimestamp == null and
      (any(.status.conditions[]?; .type == "Ready" and .status == "True") | not)) |
    .metadata | [.name, .uid, .resourceVersion] | @tsv] | join("\n")
  '
}

delete_stateful_rollback_pod() {
  options=$(jq -nc --arg uid "$3" --arg version "$4" '
    {apiVersion: "v1", kind: "DeleteOptions", preconditions: {uid: $uid, resourceVersion: $version}}
  ') || return 1
  if error=$(printf '%s' "$options" |
    kubectl delete --raw "/api/v1/namespaces/$1/pods/$2" -f - --request-timeout=10s 2>&1 >/dev/null); then
    return 0
  fi
  case "$error" in
    'Error from server (NotFound):'*) return 0 ;;
    'Error from server (Conflict):'*) return 2 ;;
    *) printf '%s\n' "$error" >&2; return 1 ;;
  esac
}

retry_stateful_recovery() {
  for _attempt in 1 2 3; do
    if "$@"; then
      return 0
    else
      result=$?
      [ "$result" = 2 ] || return "$result"
    fi
  done
  return 2
}

sync_workload() {
  sync_ns=$1 sync_name=$2 sync_revision=$3
  snapshot=$(kubectl -n "$sync_ns" get "$sync_name" -o json) || return 1
  identity_filter='[.metadata.uid, .metadata.generation]'
  identity=$(printf '%s' "$snapshot" | jq -ec "$identity_filter") || return 1
  kubectl -n "$sync_ns" rollout status "$sync_name" --timeout=150s || return 1
  # A different spec can reach rollout status while we're waiting on this one.
  # Only bless the generation and object we observed before the wait.
  for _attempt in 1 2 3; do
    current=$(kubectl -n "$sync_ns" get "$sync_name" -o json) || return 1
    [ "$identity" = "$(printf '%s' "$current" | jq -ec "$identity_filter")" ] || return 1
    patch=$(printf '%s' "$current" | good_rollout_patch "$sync_revision" "$(date -u +%Y-%m-%dT%H:%M:%SZ)") || return 1
    if output=$(kubectl -n "$sync_ns" patch "$sync_name" --type=merge -p "$patch" 2>&1); then
      printf '%s\n' "$output"
      return 0
    fi
    case "$output" in
      'Error from server (Conflict):'*) ;;
      *) break ;;
    esac
  done
  printf '%s\n' "$output" >&2
  return 1
}

# pin_image REF DIGEST FILE: rewrites every REF (an image:tag) in FILE to the
# image at DIGEST.
pin_image() {
  sed "s|$1|${1%:*}@$2|g" "$3" >"$3.tmp"
  mv "$3.tmp" "$3"
}

# ghcr_token REPO: an anonymous pull token; the packages are public.
ghcr_token() {
  curl -fsS "https://ghcr.io/token?scope=repository:$1:pull" |
    sed -n 's/.*"token":"\([^"]*\)".*/\1/p'
}

# ghcr_build_tags REPO: the sha-<short> tags of ghcr.io/REPO, one per line,
# following the registry's pagination.
ghcr_build_tags() {
  token=$(ghcr_token "$1")
  page=$(mktemp)
  next="/v2/$1/tags/list?n=1000"
  while [ -n "$next" ]; do
    curl -fsS -D "$page.headers" -o "$page" \
      -H "Authorization: Bearer ${token}" "https://ghcr.io${next}" || return 1
    grep -oE '"sha-[0-9a-f]+"' "$page" | tr -d '"'
    next=$(tr -d '\r' <"$page.headers" | sed -n 's/^link: <\([^>]*\)>.*/\1/Ip')
  done
  rm -f "$page" "$page.headers"
}

# ghcr_digest REPO TAG: the digest ghcr.io/REPO:TAG points at; empty if the
# tag doesn't exist.
ghcr_digest() {
  token=$(ghcr_token "$1")
  curl -fsSI -H "Authorization: Bearer ${token}" \
    -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json" \
    "https://ghcr.io/v2/$1/manifests/$2" |
    tr -d '\r' | sed -n 's/^docker-content-digest: //Ip'
}

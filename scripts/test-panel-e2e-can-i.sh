#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
. scripts/lib/can-i.sh

tmp="$(mktemp -d "${TMPDIR:-/tmp}/panel-can-i-test.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
mkdir "$tmp/bin"
cat >"$tmp/bin/kubectl" <<'EOF'
#!/bin/sh
printf '%s\n' 'warning: offline kubectl stub' >&2
printf '%s\n' "$KUBECTL_STUB_OUTPUT"
exit "$KUBECTL_STUB_STATUS"
EOF
chmod +x "$tmp/bin/kubectl"
PATH="$tmp/bin:$PATH"
export PATH

check() {
  expected="$1"
  output="$2"
  status="$3"
  probe_kind="$4"
  : >"$tmp/stderr"

  if [ "$probe_kind" = panel ]; then
    can_i_probe list jobs -n sandbox --as=system:serviceaccount:agents:panel 2>>"$tmp/stderr"
  else
    can_i_probe list nodes --all-namespaces --as=system:serviceaccount:agents:console 2>>"$tmp/stderr"
  fi

  [ "$CAN_I_GOT" = "$output" ] || {
    echo "FAIL: $probe_kind captured '$CAN_I_GOT', expected '$output'" >&2
    exit 1
  }
  [ "$CAN_I_STATUS" -eq "$status" ] || {
    echo "FAIL: $probe_kind status $CAN_I_STATUS, expected $status" >&2
    exit 1
  }
  grep -qx 'warning: offline kubectl stub' "$tmp/stderr" || {
    echo "FAIL: $probe_kind stderr warning was lost" >&2
    exit 1
  }
  if can_i_matches "$expected"; then
    result=match
  else
    result=mismatch
  fi
  case "$expected:$output:$status:$result" in
    yes:yes:0:match | no:no:1:match) ;;
    *)
      if [ "$result" = match ]; then
        echo "FAIL: $probe_kind accepted unexpected $output/$status for expected $expected" >&2
        exit 1
      fi
      case "$expected:$output:$status" in
        yes:yes:0 | no:no:1)
          echo "FAIL: $probe_kind rejected valid $output/$status" >&2
          exit 1
          ;;
      esac
      ;;
  esac
}

for probe_kind in panel console; do
  export KUBECTL_STUB_OUTPUT=yes KUBECTL_STUB_STATUS=0
  check yes yes 0 "$probe_kind"
  export KUBECTL_STUB_OUTPUT=no KUBECTL_STUB_STATUS=1
  check no no 1 "$probe_kind"
  export KUBECTL_STUB_OUTPUT=maybe KUBECTL_STUB_STATUS=0
  check yes maybe 0 "$probe_kind"
  export KUBECTL_STUB_OUTPUT=yes KUBECTL_STUB_STATUS=2
  check yes yes 2 "$probe_kind"
  export KUBECTL_STUB_OUTPUT=no KUBECTL_STUB_STATUS=0
  check no no 0 "$probe_kind"
  export KUBECTL_STUB_OUTPUT=yes KUBECTL_STUB_STATUS=1
  check yes yes 1 "$probe_kind"
done

echo 'ok: panel and console can-i probes keep stdout, status, and stderr separate'

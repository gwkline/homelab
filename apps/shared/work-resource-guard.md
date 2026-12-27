# Work resource guard

`work-resource-guard` is an Effect v4 program for Linux on Node 24.22.3, with a small Linux exec launcher and util-linux `flock`. It provides **cooperative filesystem headroom backpressure**, not a hard PVC quota, security boundary, or memory limit. It never deletes existing workspace/source, caches, benchmarks, credentials, lock files, or other data.

## Activation and wiring

Both environment variables must match exactly:

```sh
export WORK_RESOURCE_GUARD=1
export WORK_RESOURCE_SCOPE=work
```

Set them only in the work workload; do not set them in a shared base, global shell profile, or personal workload. Disabled or differently scoped invocations directly exec the original command, without validating guard configuration or modifying build environment options. A plain server command may still launch unwrapped builds; install the selected command shims separately in the work image/PATH.

Supervisor example (the real server entrypoint belongs after `--`):

```sh
exec /usr/local/bin/work-resource-guard run -- \
  /usr/local/bin/node /app/server.js
```

Example POSIX npm shim, installed before the real npm on the work-only PATH:

```sh
#!/bin/sh
exec /usr/local/bin/work-resource-guard build --tool npm -- \
  /opt/work-guard/real/npm "$@"
```

The t3code entrypoint runs `install-work-build-shims` to find the supported tools on the original PATH. It writes `/tmp/work-resource-guard/commands.json` and installs corresponding links under `/tmp/work-resource-guard/bin`. Resolve real executables **before** adding shims to PATH; preserve npm/pnpm launchers and rustup Cargo at their original paths. Once installed, the entrypoint and the work-only `/etc/profile.d` hook add the shim directory to PATH.

All work threads using one filesystem must share **the same lock inode** at `WORK_BUILD_LOCK`. A common `/data/.work-build.lock` serializes threads in one work container; distinct per-thread lock files would not. Separate PVCs do not serialize against each other merely because they share the same underlying ext4 filesystem: use one shared lock volume/path if multiple containers need a common slot. Do not unlink or replace a live lock file.

## Configuration

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `WORK_GUARD_PATH` | `/data` | Existing filesystem path passed to Node's `statfs` |
| `WORK_SERVER_START_GIB` | `22` | Minimum available space to start the interface/entrypoint |
| `WORK_GUARD_START_GIB` | `25` | Minimum available space to launch a build |
| `WORK_GUARD_STOP_GIB` | `20` | Stop below this available-space watermark |
| `WORK_GUARD_POLL_SECONDS` | `2` | Headroom and lock-wait polling interval |
| `WORK_GUARD_GRACE_SECONDS` | `5` | TERM/INT grace before KILL of managed groups |
| `WORK_BUILD_LOCK` | `/data/.work-build.lock` | Shared flock file; parent directory must exist |
| `WORK_SCRATCH_DIR` | unset | Non-desktop Work scratch; must already exist on the guarded SSD, be private to the runtime user, and match the `/tmp` mount |

Numbers must be finite and positive, with start strictly above stop. Invalid configuration fails closed when activated. Available space is `f_bavail * f_frsize`, excluding blocks reserved for root. Stat failures refuse new work and stop running work. No filesystem size/quota is inferred from a PVC's requested capacity.

- **Run:** wait without starting the server until at least 22 GiB is available. The interface can remain available between the server and build launch watermarks; a refused build must not hold the entire service offline. During operation, terminate below 20 GiB (or on stat errors), then exit with 75. In the work image this supervisor is container PID 1 around the entire entrypoint, so containerd also reaps escaped PTY writers. The next container waits for the higher launch watermark. Normal exits are returned, not endlessly restarted inside the same container. Shutdown signals first reach the entrypoint leader so its state saver can stop cooperatively before bounded group cleanup; the work deployment grants 15 seconds of grace. Durable session recovery remains the application's responsibility.
- **Build:** wait for one exclusive `flock` slot, checking launch headroom while waiting and again before launch. Insufficient launch headroom refuses the build rather than retrying it. Monitor during the command; insufficient space or stat failures stop it, release the slot after cleanup, and return **75**. Interrupted builds may leave partial build outputs. No cleanup occurs.
- **Commands:** exact argument boundaries and ordinary numeric exit statuses are preserved; signal deaths return conventional `128 + signal` status. Guard refusal returns 75, a missing executable 127, other exec failures 126, external TERM 143, external INT 130. No shell interpretation or argument/environment dumps occur in guard logs.
- **Nested builds:** a lock-owner token, matching file metadata, a still-held flock, and live ancestor PID validation through procfs avoid deadlocks through children that close inherited FDs. Nested wrappers exec in the outer build's group and share its ongoing monitor/slot; the higher watermark is still checked before the nested command begins. The token is an operational marker, not a credential. If possible nested ancestry cannot be read, the build fails closed with 75 instead of deadlocking its ancestor.
- **Process cleanup:** commands launch in a new session. TERM/INT and bounded KILL manage the primary process group plus a descendant-group snapshot, so a server can stop nested build sessions even if their wrappers die first. Same-group background writers are also stopped when the main command exits normally.
- **Build environment:** heavy builds default `CARGO_BUILD_JOBS=2` if unset and append `--max-old-space-size=3072` to `NODE_OPTIONS` only if no existing hyphen or underscore form of that option exists. Existing flags, quoting, explicit caps, and cargo settings remain intact, including invalid options left for the real tool to reject. These are defaults, not enforced RAM limits.
- **Read-only/lightweight queries:** sole version/help flags; package-manager help/view/info/list/why queries as supported; npm/pnpm `config get`; bun `pm ls`; cargo help/version/metadata/locate-project; docker help/version/info/inspect/ps/ images; and Depot help/version, bare nested command help, project/build/job lists, CI diagnose/status/summary/metrics, finite stdout logs and artifact metadata lists pass through unchanged. Depot builds, pulls/pushes, CI mutations, artifact downloads and logs with follow/file export stay guarded. Some queries can still write small caches or lockfiles. Unknown commands/global-option forms are treated as heavy. `make -n` is not exempt because recursive recipes can execute commands.

## Limits

Only non-desktop Work opts into scratch isolation. The server supervisor refuses to launch unless the directory is canonical (no symlink components), owned by the runtime user with mode `0700` (or `02700` with inherited setgid), writable and flock-capable, on the same non-root filesystem as `/data`, and the same inode as `/tmp`. The SSD must report a directory project quota of at most 16 GiB through `statfs`; the claim's requested capacity is not sufficient. The server, login shell and nested guarded commands use that directory for `TMPDIR`, `TEMP` and `TMP`; explicit `/tmp` writes hit the same quota. The quota rejects writes rather than deleting files. Put the quota in place before rolling out the manifest; see the [activation, rollback and verification runbook](../../deploy/work-t3code/README.md#temporary-storage-isolation).

At startup a best-effort low-priority sampler reports only allocated bytes by fixed category. It scans known trees, including the live provider home copy but not the mirror under `/data`, with a per-category entry cap, a depth cap and a short deadline. These are partial observations, not kubelet accounting or a ranking of the previous pod's writers. The saver and its exclusions are unchanged.

A local-path PVC on a shared ext4 filesystem is **not a filesystem quota**. This checks the entire backing filesystem's available space. The 5 GiB watermark gap is a reserve, not a guarantee: other writers and high-throughput builds can consume it between polls and during termination grace. Scheduling and descendant discovery add latency beyond the nominal two-second polling interval. The interface waits only below its 22 GiB startup watermark; heavy builds are refused below their separate 25 GiB watermark without stopping a healthy interface. Below the 20 GiB emergency floor, the whole container still stops to protect the node from unwrapped writers. Adjust capacity or configured thresholds rather than expecting deletion.

Only wrapped commands are serialized. Direct real-binary calls, different lock inodes, deliberate environment changes, daemonized/reparented processes that escape the descendant snapshot, and remote Docker/Depot builds are outside the hard guarantees. Remote work may continue after its local CLI is terminated. Descendant discovery depends on Linux procfs; if unavailable the primary group is still stopped and a warning is emitted. This is not hostile-code containment. Existing cgroup memory/ephemeral-storage limits and backups remain necessary. Kubernetes/PVC requested storage sizes do not become enforced quotas through this script.

## Tests

From the repository root with Node 24, npm dependencies and a C compiler installed, build the launcher and the three Node bundles with `node tools/resource-guard/build.ts OUTPUT_DIR`.

```sh
npx vitest run --project shared apps/shared/tests/work-resource-guard.test.ts
```

The Vitest fixture builds the same runtime as the image and runs the resource-guard and build-shims suites. Tests run real subprocesses, process groups, flock contention, signals, and nested Node invocations. Process integration tests inject only disk measurements; unit fixtures also cover procfs parsing and ancestry failures. No production environment variable bypasses filesystem probes, and no test fills the host disk.

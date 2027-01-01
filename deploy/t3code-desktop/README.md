# Personal T3 desktop

This personal T3 instance runs on the desktop node. Its memory limit is 18 GiB; that is a Kubernetes ceiling, not reserved RAM. The `data` claim template and standalone `t3state-t3code-desktop` claim are retained and must not be recreated during routine rollout. The deployer manages the StatefulSet; its Services, claims, policy and ExternalSecret are applied separately at bootstrap.

The pod already uses the node-local `cri-containerd-t3` AppArmor profile and `chrome-sandbox-seccomp.json` to permit its browser sandbox. The checked-in files under `node-profiles/` are the existing live profiles, not a new restriction change. Before scheduling this workload on a rebuilt desktop node, use Node.js 24 and run `bun install --frozen-lockfile` at the root of a verified checkout as an unprivileged user. Then run `sudo -- /absolute/path/to/node deploy/t3code-desktop/node-profiles/install.ts` using the host's trusted Node binary. The installer refuses a different node, symlinks, or existing divergent files. The user-namespace sysctl is **node-wide**, and the seccomp profile defaults to allow; review those security implications before installing them on a new node. They do not apply to the work namespace, which retains RuntimeDefault seccomp and no service-account token.

Personal provider settings and their persistent tool installations remain on `t3state`. A pod rollout does not migrate or reset OpenCode data; the configured OpenCode 2 environment remains separate from the old 1.x state.

[CLIProxyAPI profiles](../cliproxyapi/README.md#choose-a-profile) provide opt-in Personal and Work launchers for Claude Code and Codex. The default CLI paths retain their existing sign-ins.

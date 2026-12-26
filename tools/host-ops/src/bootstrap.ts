import { isIPv4 } from "node:net";
import path from "node:path";

import { Config, Effect, Schema } from "effect";
import { FileSystem } from "effect/FileSystem";

import type { CliOutcome, HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";
import { expectHostSuccess, HostExec } from "./host-exec.ts";
import type { HttpProbe } from "./http-probe.ts";
import { fetchVerifiedText } from "./http-probe.ts";
import { SecretPrompt } from "./prompt.ts";
import {
  K3S_INSTALLER_SHA256,
  K3S_VERSION,
  TAILSCALE_INSTALLER_SHA256,
  TAILSCALE_VERSION,
} from "./versions.ts";

export type BootstrapRequest =
  | { readonly role: "server"; readonly serverIp?: string }
  | { readonly role: "agent"; readonly serverIp: string };

export interface BootstrapOptions {
  readonly euid: number;
  readonly osReleasePath: string;
  readonly repoRoot: string;
}

const TailscaleStatus = Schema.fromJsonString(
  Schema.Struct({
    Self: Schema.optional(
      Schema.Struct({
        DNSName: Schema.optional(Schema.String),
      })
    ),
  })
);

export const parseBootstrapArgs = (
  args: readonly string[]
): Effect.Effect<BootstrapRequest, HostOpsError> => {
  const [role, serverIp] = args;
  if (role === undefined || role.length === 0) {
    return Effect.fail(
      hostOpsError("usage", "usage: bootstrap.sh server|agent [server-ip]")
    );
  }
  if (role === "server") {
    return Effect.succeed(
      serverIp ? { role: "server", serverIp } : { role: "server" }
    );
  }
  if (role === "agent") {
    if (serverIp === undefined || serverIp.length === 0) {
      return Effect.fail(
        hostOpsError("usage", "usage: bootstrap.sh agent <server-ip>")
      );
    }
    return Effect.succeed({ role: "agent", serverIp });
  }
  return Effect.fail(
    hostOpsError("usage", `unknown role: ${role} (want server or agent)`)
  );
};

export const parseOsRelease = (
  content: string
): Readonly<Record<string, string>> => {
  const map: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    map[key] = value;
  }
  return map;
};

const resolvePins = Effect.gen(function* resolvePinsProgram() {
  const k3sVersion = yield* Config.String("K3S_VERSION").pipe(
    Config.withDefault(K3S_VERSION),
    Effect.orElseSucceed(() => K3S_VERSION)
  );
  const tailscaleVersion = yield* Config.String("TAILSCALE_VERSION").pipe(
    Config.withDefault(TAILSCALE_VERSION),
    Effect.orElseSucceed(() => TAILSCALE_VERSION)
  );
  const k3sInstallerSha256 = yield* Config.String("K3S_INSTALLER_SHA256").pipe(
    Config.withDefault(K3S_INSTALLER_SHA256),
    Effect.orElseSucceed(() => K3S_INSTALLER_SHA256)
  );
  const tailscaleInstallerSha256 = yield* Config.String(
    "TAILSCALE_INSTALLER_SHA256"
  ).pipe(
    Config.withDefault(TAILSCALE_INSTALLER_SHA256),
    Effect.orElseSucceed(() => TAILSCALE_INSTALLER_SHA256)
  );
  return {
    k3sInstallerSha256,
    k3sVersion,
    tailscaleInstallerSha256,
    tailscaleVersion,
  };
});

const installRootFile = (
  mode: string,
  src: string,
  dest: string,
  stdin?: string
) =>
  Effect.gen(function* installRootFileProgram() {
    const hostExec = yield* HostExec;
    const res = yield* hostExec.run({
      args: [
        "install",
        "-D",
        "-m",
        mode,
        "-o",
        "root",
        "-g",
        "root",
        src,
        dest,
      ],
      command: "sudo",
      ...(stdin === undefined ? {} : { stdin }),
    });
    yield* expectHostSuccess(res, `sudo install ${dest}`);
  });

export const runBootstrap = (
  request: BootstrapRequest,
  options: BootstrapOptions
): Effect.Effect<
  CliOutcome,
  HostOpsError,
  HostExec | HttpProbe | FileSystem | SecretPrompt
> =>
  Effect.gen(function* runBootstrapProgram() {
    const hostExec = yield* HostExec;
    const fs = yield* FileSystem;
    const stdout: string[] = [];

    if (options.euid === 0) {
      return yield* hostOpsError(
        "preflight",
        "run as a normal user with sudo access, not root"
      );
    }

    const osReleaseText = yield* fs
      .readFileString(options.osReleasePath)
      .pipe(
        Effect.mapError(() =>
          hostOpsError("preflight", `cannot read ${options.osReleasePath}`)
        )
      );
    const osInfo = parseOsRelease(osReleaseText);
    if (osInfo.ID !== "ubuntu" || osInfo.VERSION_ID !== "24.04") {
      return yield* hostOpsError(
        "preflight",
        `unsupported OS: bootstrap targets Ubuntu 24.04 (found ${osInfo.ID ?? "unknown"} ${osInfo.VERSION_ID ?? "unknown"})`
      );
    }

    const archRes = yield* hostExec
      .run({ args: ["--print-architecture"], command: "dpkg" })
      .pipe(
        Effect.flatMap((r) => expectHostSuccess(r, "dpkg --print-architecture"))
      );
    const arch = archRes.stdout.trim();
    if (arch !== "amd64" && arch !== "arm64") {
      return yield* hostOpsError(
        "preflight",
        `unsupported architecture: ${arch} (need amd64 or arm64)`
      );
    }

    const pins = yield* resolvePins;
    const apiVip =
      request.role === "server"
        ? (yield* Config.String("K3S_API_VIP").pipe(
            Config.withDefault(""),
            Effect.mapError(() =>
              hostOpsError("preflight", "cannot read K3S_API_VIP")
            )
          )).trim()
        : "";
    if (apiVip && !isIPv4(apiVip)) {
      return yield* hostOpsError(
        "preflight",
        "K3S_API_VIP must be an IPv4 address"
      );
    }

    yield* Effect.scoped(
      Effect.gen(function* bootstrapStepsProgram() {
        const tmpDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "homelab-bootstrap-" })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("io", "failed to create temporary directory")
            )
          );

        yield* hostExec
          .run({ args: ["-v"], command: "sudo", inheritStdio: true })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "sudo -v")));

        stdout.push("==> installing prerequisites");
        yield* hostExec
          .run({ args: ["apt-get", "update", "-y"], command: "sudo" })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "apt-get update")));
        yield* hostExec
          .run({
            args: [
              "apt-get",
              "install",
              "-y",
              "curl",
              "ca-certificates",
              "git",
              "jq",
              "open-iscsi",
              "nfs-common",
            ],
            command: "sudo",
          })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "apt-get install")));

        stdout.push("==> enabling open-iscsi (Longhorn storage prerequisite)");
        yield* hostExec
          .run({
            args: ["systemctl", "enable", "--now", "iscsid"],
            command: "sudo",
          })
          .pipe(
            Effect.flatMap((r) =>
              expectHostSuccess(r, "systemctl enable --now iscsid")
            )
          );

        // Grow root LV into free VG space when > 1 GiB is available.
        const vgsRes = yield* hostExec
          .run({
            args: ["vgs", "--noheadings", "--units", "k", "-o", "vg_free"],
            command: "sudo",
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              command: "sudo",
              exitCode: 1,
              stderr: "",
              stdout: "0",
            }))
          );
        const freeDigits =
          vgsRes.exitCode === 0 ? vgsRes.stdout.replaceAll(/\D/gu, "") : "0";
        const vfreeKb = freeDigits.length > 0 ? Number(freeDigits) : 0;
        if (vfreeKb > 1_048_576) {
          stdout.push(
            `==> growing root LV into ${vfreeKb} KiB of free VG space`
          );
          yield* hostExec
            .run({
              args: ["lvextend", "-l", "+100%FREE", "/dev/ubuntu-vg/ubuntu-lv"],
              command: "sudo",
            })
            .pipe(Effect.flatMap((r) => expectHostSuccess(r, "lvextend")));
          yield* hostExec
            .run({
              args: ["resize2fs", "/dev/ubuntu-vg/ubuntu-lv"],
              command: "sudo",
            })
            .pipe(Effect.flatMap((r) => expectHostSuccess(r, "resize2fs")));
        } else {
          stdout.push(
            `==> root LV: no meaningful VG free space (${vfreeKb} KiB); skipping growth`
          );
        }

        stdout.push(`==> installing tailscale ${pins.tailscaleVersion}`);
        const tsUrl = `https://raw.githubusercontent.com/tailscale/tailscale/v${pins.tailscaleVersion}/scripts/installer.sh`;
        stdout.push(`==> fetching installer: ${tsUrl}`);
        const tsScript = yield* fetchVerifiedText(
          tsUrl,
          pins.tailscaleInstallerSha256
        );
        const tsPath = path.join(tmpDir, "tailscale-install.sh");
        yield* fs
          .writeFileString(tsPath, tsScript, { mode: 0o700 })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("io", "failed writing tailscale installer")
            )
          );
        yield* hostExec
          .run({
            args: [tsPath],
            command: "sh",
            env: { TAILSCALE_VERSION: pins.tailscaleVersion },
          })
          .pipe(
            Effect.flatMap((r) => expectHostSuccess(r, "tailscale installer"))
          );
        yield* hostExec
          .run({
            args: ["tailscale", "up", "--ssh"],
            command: "sudo",
            inheritStdio: true,
            timeoutMs: 600_000,
          })
          .pipe(
            Effect.flatMap((r) => expectHostSuccess(r, "sudo tailscale up"))
          );

        stdout.push("==> disabling sleep (agent host must stay awake)");
        yield* hostExec
          .run({
            args: [
              "systemctl",
              "mask",
              "sleep.target",
              "suspend.target",
              "hibernate.target",
              "hybrid-sleep.target",
            ],
            command: "sudo",
          })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "systemctl mask")));

        stdout.push("==> raising inotify limits");
        yield* hostExec
          .run({
            args: ["tee", "/etc/sysctl.d/90-inotify.conf"],
            command: "sudo",
            stdin:
              "fs.inotify.max_user_instances = 8192\nfs.inotify.max_user_watches = 524288\n",
          })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "write inotify")));
        yield* hostExec
          .run({
            args: ["sysctl", "-q", "-p", "/etc/sysctl.d/90-inotify.conf"],
            command: "sudo",
          })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "sysctl")));

        stdout.push("==> installing bounded node journal retention");
        yield* installRootFile(
          "0644",
          path.join(options.repoRoot, "bootstrap/journald.conf"),
          "/etc/systemd/journald.conf.d/90-homelab-storage.conf"
        );
        yield* hostExec
          .run({
            args: ["systemctl", "restart", "systemd-journald"],
            command: "sudo",
          })
          .pipe(
            Effect.flatMap((r) =>
              expectHostSuccess(r, "systemctl restart systemd-journald")
            )
          );

        stdout.push(
          "==> installing /etc/rancher/k3s/config.yaml and kubelet-config.yaml"
        );
        yield* installRootFile(
          "0600",
          path.join(options.repoRoot, "bootstrap/k3s-config.yaml"),
          "/etc/rancher/k3s/config.yaml"
        );
        yield* installRootFile(
          "0600",
          path.join(options.repoRoot, "bootstrap/kubelet-config.yaml"),
          "/etc/rancher/k3s/kubelet-config.yaml"
        );

        const k3sUrl = `https://raw.githubusercontent.com/k3s-io/k3s/${pins.k3sVersion}/install.sh`;

        if (request.role === "server") {
          const hasDb = yield* hostExec.run({
            args: ["test", "-d", "/var/lib/rancher/k3s/server/db"],
            command: "sudo",
          });
          if (hasDb.exitCode === 0) {
            const hasEnc = yield* hostExec.run({
              args: [
                "test",
                "-f",
                "/var/lib/rancher/k3s/server/cred/encryption-config.json",
              ],
              command: "sudo",
            });
            if (hasEnc.exitCode !== 0) {
              return yield* hostOpsError(
                "preflight",
                "existing server without secrets encryption: run 'sudo k3s secrets-encrypt enable' first (docs/runbook-server-cluster.md)"
              );
            }
          }

          yield* installRootFile(
            "0600",
            path.join(options.repoRoot, "bootstrap/k3s-server-config.yaml"),
            "/etc/rancher/k3s/config.yaml.d/05-server.yaml"
          );
          yield* installRootFile(
            "0600",
            path.join(options.repoRoot, "bootstrap/audit-policy.yaml"),
            "/etc/rancher/k3s/audit-policy.yaml"
          );
          yield* hostExec
            .run({
              args: [
                "install",
                "-d",
                "-m",
                "0700",
                "-o",
                "root",
                "-g",
                "root",
                "/var/lib/rancher/k3s/server/logs",
              ],
              command: "sudo",
            })
            .pipe(
              Effect.flatMap((r) =>
                expectHostSuccess(r, "create k3s server logs dir")
              )
            );

          const tsIpRes = yield* hostExec
            .run({ args: ["ip", "-4"], command: "tailscale" })
            .pipe(
              Effect.flatMap((r) => expectHostSuccess(r, "tailscale ip -4"))
            );
          const tsIp = tsIpRes.stdout.trim();
          const tsStatusRes = yield* hostExec
            .run({
              args: ["status", "--json", "--peers=false"],
              command: "tailscale",
            })
            .pipe(
              Effect.flatMap((r) => expectHostSuccess(r, "tailscale status"))
            );
          const parsedStatus = yield* Schema.decodeEffect(TailscaleStatus)(
            tsStatusRes.stdout
          ).pipe(
            Effect.mapError(() =>
              hostOpsError(
                "preflight",
                "cannot read the tailnet name and IP from tailscale"
              )
            )
          );
          const rawDns = parsedStatus.Self?.DNSName ?? "";
          const tsName = rawDns.endsWith(".") ? rawDns.slice(0, -1) : rawDns;
          if (tsIp.length === 0 || tsName.length === 0) {
            return yield* hostOpsError(
              "preflight",
              "cannot read the tailnet name and IP from tailscale"
            );
          }

          const sans = apiVip ? [tsName, tsIp, apiVip] : [tsName, tsIp];
          stdout.push(`==> API certificate SANs: ${sans.join(" ")}`);
          const tailnetTmpPath = path.join(tmpDir, "10-tailnet.yaml");
          yield* fs
            .writeFileString(
              tailnetTmpPath,
              `tls-san:\n${sans.map((san) => `  - ${san}\n`).join("")}`,
              { mode: 0o600 }
            )
            .pipe(
              Effect.mapError(() =>
                hostOpsError("io", "failed writing tailnet k3s config")
              )
            );
          yield* installRootFile(
            "0600",
            tailnetTmpPath,
            "/etc/rancher/k3s/config.yaml.d/10-tailnet.yaml"
          );

          stdout.push(`==> installing k3s ${pins.k3sVersion} (control-plane)`);
        }

        const installEnv = {
          INSTALL_K3S_VERSION: pins.k3sVersion,
          K3S_URL: request.serverIp ? `https://${request.serverIp}:6443` : "",
        };
        const k3sPath = path.join(tmpDir, "k3s-install.sh");
        const args = [k3sPath, request.role];
        let token = "";
        if (request.serverIp) {
          const envToken = yield* Config.String("K3S_TOKEN").pipe(
            Config.withDefault(""),
            Effect.orElseSucceed(() => "")
          );
          const prompt = yield* SecretPrompt;
          token =
            envToken.length > 0
              ? envToken
              : yield* prompt.readSecret(
                  "node token (from server: /var/lib/rancher/k3s/server/node-token): "
                );
          if (!token) {
            return yield* hostOpsError(
              "preflight",
              "a k3s node token is required to join"
            );
          }
          stdout.push(`==> joining cluster at ${request.serverIp}`);
        } else {
          args.push("--cluster-init");
        }

        stdout.push(`==> fetching installer: ${k3sUrl}`);
        const k3sScript = yield* fetchVerifiedText(
          k3sUrl,
          pins.k3sInstallerSha256
        );
        yield* fs
          .writeFileString(k3sPath, k3sScript, { mode: 0o700 })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("io", "failed writing k3s installer")
            )
          );
        yield* hostExec
          .run({
            args,
            command: "sh",
            env: installEnv,
            secrets: { K3S_TOKEN: token },
          })
          .pipe(
            Effect.flatMap((r) =>
              expectHostSuccess(r, `k3s ${request.role} install`)
            )
          );
        if (request.role === "server") {
          stdout.push(
            "==> kubeconfig: /etc/rancher/k3s/k3s.yaml",
            "==> node token: /var/lib/rancher/k3s/server/node-token"
          );
        }
      })
    );

    stdout.push("==> done. verify with: kubectl get nodes");
    return { exitCode: 0, stderr: [], stdout };
  });

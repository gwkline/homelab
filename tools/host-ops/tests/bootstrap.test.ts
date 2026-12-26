import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";

import {
  parseBootstrapArgs,
  parseOsRelease,
  runBootstrap,
} from "../src/bootstrap.ts";
import type { HostCommandResult, HostCommandSpec } from "../src/host-exec.ts";
import { HostExec } from "../src/host-exec.ts";
import { HttpProbe, sha256Hex } from "../src/http-probe.ts";
import { SecretPrompt } from "../src/prompt.ts";

const makeHostFake = (
  handler: (spec: HostCommandSpec) => HostCommandResult
) => {
  const calls: HostCommandSpec[] = [];
  const layer = Layer.succeed(HostExec)(
    HostExec.of({
      hasBinary: () => Effect.succeed(true),
      run: (spec) => {
        calls.push(spec);
        return Effect.succeed(handler(spec));
      },
    })
  );
  return { calls, layer };
};

const makeHttpFake = (responses: Record<string, string>) =>
  Layer.succeed(HttpProbe)(
    HttpProbe.of({
      fetchText: (url) => {
        const body = responses[url];
        return body === undefined
          ? Effect.die(new Error(`unexpected url: ${url}`))
          : Effect.succeed(body);
      },
      probeStatus: () => Effect.succeed({ ok: true, status: 200 }),
    })
  );

describe("bootstrap", () => {
  it.effect("parses server and agent arguments", () =>
    Effect.gen(function* () {
      expect(yield* parseBootstrapArgs(["server"])).toEqual({ role: "server" });
      expect(yield* parseBootstrapArgs(["server", "10.0.0.5"])).toEqual({
        role: "server",
        serverIp: "10.0.0.5",
      });
      expect(yield* parseBootstrapArgs(["agent", "10.0.0.5"])).toEqual({
        role: "agent",
        serverIp: "10.0.0.5",
      });
      const bad = yield* Effect.exit(parseBootstrapArgs(["worker"]));
      expect(bad._tag).toBe("Failure");
      const missingIp = yield* Effect.exit(parseBootstrapArgs(["agent"]));
      expect(missingIp._tag).toBe("Failure");
    })
  );

  it("parses /etc/os-release", () => {
    expect(
      parseOsRelease('ID=ubuntu\nVERSION_ID="24.04"\n# comment\n')
    ).toEqual({
      ID: "ubuntu",
      VERSION_ID: "24.04",
    });
  });

  it.effect.each([undefined, "192.168.1.50"])(
    "bootstraps a server node with verified installers and tailnet SANs (join: %s)",
    (serverIp) =>
      Effect.gen(function* () {
        const tmp = mkdtempSync(path.join(os.tmpdir(), "bootstrap-test-"));
        try {
          const osRelease = path.join(tmp, "os-release");
          writeFileSync(osRelease, 'ID=ubuntu\nVERSION_ID="24.04"\n');
          const tsBody = "#!/bin/sh\necho tailscale\n";
          const k3sBody = "#!/bin/sh\necho k3s\n";
          const tsSha = sha256Hex(tsBody);
          const k3sSha = sha256Hex(k3sBody);

          let installedTailnetYaml = "";
          const host = makeHostFake((spec) => {
            if (
              spec.command === "sudo" &&
              spec.args[0] === "install" &&
              spec.args.includes(
                "/etc/rancher/k3s/config.yaml.d/10-tailnet.yaml"
              )
            ) {
              const sourcePath = spec.args.at(-2) ?? "";
              installedTailnetYaml = readFileSync(sourcePath, "utf-8");
            }
            if (spec.command === "dpkg") {
              return {
                command: "dpkg",
                exitCode: 0,
                stderr: "",
                stdout: "amd64\n",
              };
            }
            if (spec.command === "sudo" && spec.args[0] === "vgs") {
              return {
                command: "sudo",
                exitCode: 0,
                stderr: "",
                stdout: "2097152k\n",
              };
            }
            if (spec.command === "sudo" && spec.args[0] === "test") {
              return { command: "sudo", exitCode: 1, stderr: "", stdout: "" };
            }
            if (spec.command === "tailscale" && spec.args[0] === "ip") {
              return {
                command: "tailscale",
                exitCode: 0,
                stderr: "",
                stdout: "100.64.0.10\n",
              };
            }
            if (spec.command === "tailscale" && spec.args[0] === "status") {
              return {
                command: "tailscale",
                exitCode: 0,
                stderr: "",
                stdout: JSON.stringify({
                  Self: { DNSName: "node1.example.ts.net." },
                }),
              };
            }
            return {
              command: spec.command,
              exitCode: 0,
              stderr: "",
              stdout: "",
            };
          });

          const envLayer = Layer.succeed(ConfigProvider.ConfigProvider)(
            ConfigProvider.fromEnv({
              env: {
                ...(serverIp
                  ? {
                      K3S_API_VIP: "192.168.1.50",
                      K3S_TOKEN: "K10secret::node",
                    }
                  : {}),
                K3S_INSTALLER_SHA256: k3sSha,
                K3S_VERSION: "v1.36.6+k3s1",
                TAILSCALE_INSTALLER_SHA256: tsSha,
                TAILSCALE_VERSION: "1.104.7",
              },
            })
          );

          const outcome = yield* runBootstrap(
            serverIp ? { role: "server", serverIp } : { role: "server" },
            { euid: 1000, osReleasePath: osRelease, repoRoot: tmp }
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeFileSystem.layer,
                host.layer,
                makeHttpFake({
                  "https://raw.githubusercontent.com/k3s-io/k3s/v1.36.6+k3s1/install.sh":
                    k3sBody,
                  "https://raw.githubusercontent.com/tailscale/tailscale/v1.104.7/scripts/installer.sh":
                    tsBody,
                }),
                Layer.succeed(SecretPrompt)(
                  SecretPrompt.of({ readSecret: () => Effect.succeed("") })
                ),
                envLayer
              )
            )
          );

          expect(outcome.exitCode).toBe(0);
          expect(
            host.calls.some(
              (c) =>
                c.command === "sudo" &&
                c.args[0] === "apt-get" &&
                c.args.includes("open-iscsi") &&
                c.args.includes("nfs-common")
            )
          ).toBe(true);
          expect(
            host.calls.some(
              (c) =>
                c.command === "sudo" &&
                c.args[0] === "systemctl" &&
                c.args[1] === "enable" &&
                c.args[2] === "--now" &&
                c.args[3] === "iscsid"
            )
          ).toBe(true);
          expect(
            host.calls.some(
              (c) => c.command === "sudo" && c.args[0] === "lvextend"
            )
          ).toBe(true);
          const tailnetInstall = host.calls.find(
            (c) =>
              c.command === "sudo" &&
              c.args.includes("/etc/rancher/k3s/config.yaml.d/10-tailnet.yaml")
          );
          expect(tailnetInstall?.args).not.toContain("/dev/stdin");
          expect(installedTailnetYaml).toBe(
            `tls-san:\n  - node1.example.ts.net\n  - 100.64.0.10\n${serverIp ? "  - 192.168.1.50\n" : ""}`
          );
          const k3sCall = host.calls.find(
            (c) => c.command === "sh" && c.args.includes("server")
          );
          expect(k3sCall?.args.slice(1)).toEqual(
            serverIp ? ["server"] : ["server", "--cluster-init"]
          );
          expect(k3sCall?.env?.K3S_URL).toBe(
            serverIp ? `https://${serverIp}:6443` : ""
          );
          expect(k3sCall?.secrets?.K3S_TOKEN).toBe(
            serverIp ? "K10secret::node" : ""
          );
          if (serverIp) {
            expect(outcome.stdout.join("\n")).toContain(serverIp);
          }
          expect(
            host.calls.some((c) =>
              c.args.includes("/etc/rancher/k3s/audit-policy.yaml")
            )
          ).toBe(true);
          expect(
            host.calls.some(
              (c) =>
                c.command === "sudo" &&
                c.args.includes("/etc/rancher/k3s/config.yaml.d/05-server.yaml")
            )
          ).toBe(true);
        } finally {
          rmSync(tmp, { force: true, recursive: true });
        }
      })
  );

  it.effect(
    "refuses to run as root or on unsupported OS or sha256 mismatch",
    () =>
      Effect.gen(function* () {
        const tmp = mkdtempSync(path.join(os.tmpdir(), "bootstrap-fail-"));
        try {
          const osRelease = path.join(tmp, "os-release");
          writeFileSync(osRelease, 'ID=debian\nVERSION_ID="12"\n');
          const host = makeHostFake(() => ({
            command: "dpkg",
            exitCode: 0,
            stderr: "",
            stdout: "amd64\n",
          }));
          const baseLayer = Layer.mergeAll(
            NodeFileSystem.layer,
            host.layer,
            makeHttpFake({}),
            Layer.succeed(SecretPrompt)(
              SecretPrompt.of({ readSecret: () => Effect.succeed("") })
            )
          );

          const rootErr = yield* runBootstrap(
            { role: "server" },
            { euid: 0, osReleasePath: osRelease, repoRoot: tmp }
          ).pipe(Effect.provide(baseLayer), Effect.flip);
          expect(rootErr.message).toContain("not root");

          const osErr = yield* runBootstrap(
            { role: "server" },
            { euid: 1000, osReleasePath: osRelease, repoRoot: tmp }
          ).pipe(Effect.provide(baseLayer), Effect.flip);
          expect(osErr.message).toContain("unsupported OS");
          writeFileSync(osRelease, 'ID=ubuntu\nVERSION_ID="24.04"\n');
          const vipErr = yield* runBootstrap(
            { role: "server" },
            { euid: 1000, osReleasePath: osRelease, repoRoot: tmp }
          ).pipe(
            Effect.provide(
              Layer.merge(
                baseLayer,
                Layer.succeed(ConfigProvider.ConfigProvider)(
                  ConfigProvider.fromEnv({ env: { K3S_API_VIP: "not-an-ip" } })
                )
              )
            ),
            Effect.flip
          );
          expect(vipErr.message).toBe("K3S_API_VIP must be an IPv4 address");
        } finally {
          rmSync(tmp, { force: true, recursive: true });
        }
      })
  );

  it.effect(
    "agent node skips server-only config and passes K3S_TOKEN via secrets",
    () =>
      Effect.gen(function* () {
        const tmp = mkdtempSync(path.join(os.tmpdir(), "bootstrap-agent-"));
        try {
          const osRelease = path.join(tmp, "os-release");
          writeFileSync(osRelease, 'ID=ubuntu\nVERSION_ID="24.04"\n');
          const tsBody = "#!/bin/sh\necho ts\n";
          const k3sBody = "#!/bin/sh\necho k3s\n";

          const host = makeHostFake((spec) => {
            if (spec.command === "dpkg") {
              return {
                command: "dpkg",
                exitCode: 0,
                stderr: "",
                stdout: "arm64\n",
              };
            }
            if (spec.command === "sudo" && spec.args[0] === "vgs") {
              return {
                command: "sudo",
                exitCode: 0,
                stderr: "",
                stdout: "0k\n",
              };
            }
            return {
              command: spec.command,
              exitCode: 0,
              stderr: "",
              stdout: "",
            };
          });

          const envLayer = Layer.succeed(ConfigProvider.ConfigProvider)(
            ConfigProvider.fromEnv({
              env: {
                K3S_INSTALLER_SHA256: sha256Hex(k3sBody),
                K3S_VERSION: "v1.36.6+k3s1",
                TAILSCALE_INSTALLER_SHA256: sha256Hex(tsBody),
                TAILSCALE_VERSION: "1.104.7",
              },
            })
          );

          const outcome = yield* runBootstrap(
            { role: "agent", serverIp: "192.168.1.50" },
            { euid: 1000, osReleasePath: osRelease, repoRoot: tmp }
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeFileSystem.layer,
                host.layer,
                makeHttpFake({
                  "https://raw.githubusercontent.com/k3s-io/k3s/v1.36.6+k3s1/install.sh":
                    k3sBody,
                  "https://raw.githubusercontent.com/tailscale/tailscale/v1.104.7/scripts/installer.sh":
                    tsBody,
                }),
                Layer.succeed(SecretPrompt)(
                  SecretPrompt.of({
                    readSecret: () => Effect.succeed("K10secret::node"),
                  })
                ),
                envLayer
              )
            )
          );

          expect(outcome.exitCode).toBe(0);
          expect(
            host.calls.some(
              (c) =>
                c.command === "sudo" &&
                c.args.includes("/etc/rancher/k3s/config.yaml.d/05-server.yaml")
            )
          ).toBe(false);
          const k3sCall = host.calls.find(
            (c) => c.command === "sh" && c.args.includes("agent")
          );
          expect(k3sCall?.env?.K3S_URL).toBe("https://192.168.1.50:6443");
          expect(k3sCall?.secrets?.K3S_TOKEN).toBe("K10secret::node");
        } finally {
          rmSync(tmp, { force: true, recursive: true });
        }
      })
  );
});

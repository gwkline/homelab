import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(import.meta.dirname, "../../..");

// Top-level keys accepted by `k3s agent` (v1.36.6+k3s1). Server-only keys such
// as `disable`, `secrets-encryption`, `kube-apiserver-arg`, `tls-san`, and
// `kube-controller-manager-arg` cause `k3s agent` to exit fatally.
const VALID_K3S_AGENT_TOP_LEVEL_KEYS = new Set([
  "kubelet-arg",
  "kube-proxy-arg",
  "node-label",
  "node-taint",
  "node-name",
  "node-ip",
  "node-external-ip",
  "resolv-conf",
  "flannel-iface",
  "prefer-bundled-bin",
  "protect-kernel-defaults",
  "selinux",
  "lb-server-port",
  "pause-image",
  "snapshotter",
  "private-registry",
  "system-default-registry",
  "airgap-extra-registry",
  "data-dir",
  "token",
  "token-file",
  "server",
]);

// Server-only keys for the bootstrap config and its host-only drop-ins.
const VALID_K3S_SERVER_ONLY_KEYS = new Set([
  "disable",
  "secrets-encryption",
  "etcd-s3",
  "etcd-s3-access-key",
  "etcd-s3-bucket",
  "etcd-s3-endpoint",
  "etcd-s3-folder",
  "etcd-s3-region",
  "etcd-s3-retention",
  "etcd-s3-secret-key",
  "etcd-snapshot-compress",
  "etcd-snapshot-retention",
  "etcd-snapshot-schedule-cron",
  "kube-apiserver-arg",
  "kube-controller-manager-arg",
  "kube-scheduler-arg",
  "kube-cloud-controller-manager-arg",
  "tls-san",
]);

// Real Kubernetes v1.36 kubelet CLI flags (plus k3s's `config` / `config-dir`
// drop-in flags). KubeletConfiguration-only fields such as
// `shutdown-grace-period`, `shutdown-grace-period-critical-pods`, and
// `image-maximum-gc-age` are intentionally absent because kubelet rejects them
// as unknown CLI flags.
const VALID_KUBELET_CLI_FLAGS = new Set([
  "config",
  "config-dir",
  "image-gc-high-threshold",
  "image-gc-low-threshold",
  "minimum-image-ttl-duration",
  "system-reserved",
  "kube-reserved",
  "eviction-hard",
  "eviction-soft",
  "eviction-soft-grace-period",
  "eviction-max-pod-grace-period",
  "eviction-minimum-reclaim",
  "eviction-pressure-transition-period",
  "pod-max-pids",
  "seccomp-default",
  "max-pods",
  "read-only-port",
  "cluster-dns",
  "cluster-domain",
  "feature-gates",
  "node-status-update-frequency",
  "streaming-connection-idle-timeout",
  "volume-stats-agg-period",
  "kubelet-cgroups",
  "system-cgroups",
]);

// Validated KubeletConfiguration (kubelet.config.k8s.io/v1beta1) fields used in
// bootstrap/kubelet-config.yaml.
const VALID_KUBELET_CONFIG_FIELDS = new Set([
  "apiVersion",
  "kind",
  "imageMaximumGCAge",
  "imageMinimumGCAge",
  "imageGCHighThresholdPercent",
  "imageGCLowThresholdPercent",
  "shutdownGracePeriod",
  "shutdownGracePeriodCriticalPods",
]);

const parseIniSection = (
  text: string,
  sectionName: string
): Record<string, string> => {
  const out: Record<string, string> = {};
  let current = "";
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith(";")) {
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      current = line.slice(1, -1).trim();
      continue;
    }
    if (current === sectionName) {
      const eq = line.indexOf("=");
      if (eq > 0) {
        out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
    }
  }
  return out;
};

const readYamlRecord = (relPath: string): Record<string, unknown> => {
  const parsed: unknown = parseYaml(
    readFileSync(path.join(ROOT, relPath), "utf-8")
  );
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${relPath} must parse as a YAML mapping`);
  }
  return parsed as Record<string, unknown>;
};

describe("NodeStoragePolicy", () => {
  it("journald has bounded persistent and runtime storage", () => {
    const text = readFileSync(
      path.join(ROOT, "bootstrap/journald.conf"),
      "utf-8"
    );
    expect(parseIniSection(text, "Journal")).toEqual({
      SystemMaxUse: "512M",
      SystemKeepFree: "25G",
      SystemMaxFileSize: "64M",
      RuntimeMaxUse: "128M",
      MaxRetentionSec: "14day",
    });
  });

  it("image GC is earlier than default and hysteretic", () => {
    const config = readFileSync(
      path.join(ROOT, "bootstrap/k3s-config.yaml"),
      "utf-8"
    );
    const highMatch = /image-gc-high-threshold=(?<value>\d+)/u.exec(config);
    const lowMatch = /image-gc-low-threshold=(?<value>\d+)/u.exec(config);
    expect(highMatch).not.toBeNull();
    expect(lowMatch).not.toBeNull();
    const high = Number(highMatch?.groups?.value);
    const low = Number(lowMatch?.groups?.value);
    expect([high, low]).toEqual([70, 50]);
    expect(low).toBeLessThan(high);
    expect(high).toBeLessThan(85);
  });

  it("k3s shared config is agent-safe and uses valid kubelet CLI flags", () => {
    const parsed = readYamlRecord("bootstrap/k3s-config.yaml");
    expect(Object.keys(parsed).length).toBeGreaterThan(0);
    for (const key of Object.keys(parsed)) {
      expect(VALID_K3S_AGENT_TOP_LEVEL_KEYS.has(key)).toBe(true);
      expect(VALID_K3S_SERVER_ONLY_KEYS.has(key)).toBe(false);
    }

    const kubeletArgs = parsed["kubelet-arg"];
    expect(Array.isArray(kubeletArgs)).toBe(true);
    expect((kubeletArgs as unknown[]).length).toBeGreaterThan(0);
    for (const entry of kubeletArgs as string[]) {
      const flag = entry.replace(/^-+/u, "").split("=", 1)[0] ?? "";
      expect(VALID_KUBELET_CLI_FLAGS.has(flag)).toBe(true);
    }
  });

  it("k3s server config holds server-only keys and installs for server only", () => {
    const serverCfg = readYamlRecord("bootstrap/k3s-server-config.yaml");
    expect(new Set(Object.keys(serverCfg))).toEqual(
      new Set([
        "disable",
        "secrets-encryption",
        "etcd-s3-bucket",
        "etcd-s3-endpoint",
        "etcd-s3-folder",
        "etcd-s3-region",
        "etcd-s3-retention",
        "etcd-snapshot-compress",
        "etcd-snapshot-retention",
        "etcd-snapshot-schedule-cron",
        "kube-apiserver-arg",
        "kube-controller-manager-arg",
      ])
    );
    expect(serverCfg["etcd-snapshot-compress"]).toBe(true);
    expect(serverCfg["etcd-snapshot-retention"]).toBe(8);
    expect(serverCfg["etcd-snapshot-schedule-cron"]).toBe("0 */6 * * *");
    expect(serverCfg["etcd-s3-bucket"]).toBe("gwkline-homelab-pg-pitr");
    expect(serverCfg["etcd-s3-endpoint"]).toBe(
      "s3.us-west-004.backblazeb2.com"
    );
    expect(serverCfg["etcd-s3-folder"]).toBe("etcd-snapshots");
    expect(serverCfg["etcd-s3-region"]).toBe("us-west-004");
    expect(serverCfg["etcd-s3-retention"]).toBe(28);
    expect(serverCfg).not.toHaveProperty("etcd-s3");
    expect(serverCfg).not.toHaveProperty("etcd-s3-access-key");
    expect(serverCfg).not.toHaveProperty("etcd-s3-secret-key");
    for (const key of Object.keys(serverCfg)) {
      expect(VALID_K3S_SERVER_ONLY_KEYS.has(key)).toBe(true);
    }

    const bootstrapTs = readFileSync(
      path.join(ROOT, "tools/host-ops/src/bootstrap.ts"),
      "utf-8"
    );
    const serverBranchIdx = bootstrapTs.indexOf(
      'if (request.role === "server")'
    );
    const agentBranchIdx = bootstrapTs.indexOf("} else {", serverBranchIdx);
    const installIdx = bootstrapTs.indexOf("bootstrap/k3s-server-config.yaml");
    expect(serverBranchIdx).toBeGreaterThan(-1);
    expect(agentBranchIdx).toBeGreaterThan(serverBranchIdx);
    expect(installIdx).toBeGreaterThan(serverBranchIdx);
    expect(installIdx).toBeLessThan(agentBranchIdx);
    expect(bootstrapTs).toContain(
      "/etc/rancher/k3s/config.yaml.d/05-server.yaml"
    );
  });

  it("kubelet config drop-in has image GC age and shutdown grace periods", () => {
    const k3sConfig = readFileSync(
      path.join(ROOT, "bootstrap/k3s-config.yaml"),
      "utf-8"
    );
    expect(k3sConfig).toContain("config=/etc/rancher/k3s/kubelet-config.yaml");

    const kubeletCfg = readYamlRecord("bootstrap/kubelet-config.yaml");
    for (const key of Object.keys(kubeletCfg)) {
      expect(VALID_KUBELET_CONFIG_FIELDS.has(key)).toBe(true);
    }
    expect(kubeletCfg.apiVersion).toBe("kubelet.config.k8s.io/v1beta1");
    expect(kubeletCfg.kind).toBe("KubeletConfiguration");
    expect(kubeletCfg.imageMaximumGCAge).toBe("24h");
    expect(kubeletCfg.shutdownGracePeriod).toBe("90s");
    expect(kubeletCfg.shutdownGracePeriodCriticalPods).toBe("30s");

    const bootstrapTs = readFileSync(
      path.join(ROOT, "tools/host-ops/src/bootstrap.ts"),
      "utf-8"
    );
    expect(bootstrapTs).toContain("bootstrap/kubelet-config.yaml");
    expect(bootstrapTs).toContain("/etc/rancher/k3s/kubelet-config.yaml");
  });

  it("bootstrap installs journald drop-in without vacuuming user data", () => {
    const bootstrapTs = readFileSync(
      path.join(ROOT, "tools/host-ops/src/bootstrap.ts"),
      "utf-8"
    );
    expect(bootstrapTs).toContain("bootstrap/journald.conf");
    expect(bootstrapTs).toContain(
      "/etc/systemd/journald.conf.d/90-homelab-storage.conf"
    );
    expect(bootstrapTs).toContain("systemd-journald");
    expect(bootstrapTs).not.toContain("journalctl --vacuum");
    expect(bootstrapTs).not.toContain("rm -rf /var/log");
  });
});

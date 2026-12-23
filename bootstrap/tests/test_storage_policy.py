import configparser
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]

# Top-level keys accepted by `k3s agent` (v1.36.6+k3s1). Server-only keys such
# as `disable`, `secrets-encryption`, `kube-apiserver-arg`, `tls-san`, and
# `kube-controller-manager-arg` cause `k3s agent` to exit fatally.
VALID_K3S_AGENT_TOP_LEVEL_KEYS = frozenset({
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
})

# Server-only keys expected in bootstrap/k3s-server-config.yaml.
VALID_K3S_SERVER_ONLY_KEYS = frozenset({
    "disable",
    "secrets-encryption",
    "kube-apiserver-arg",
    "kube-controller-manager-arg",
    "kube-scheduler-arg",
    "kube-cloud-controller-manager-arg",
    "tls-san",
})

# Real Kubernetes v1.36 kubelet CLI flags (plus k3s's `config` / `config-dir`
# drop-in flags). KubeletConfiguration-only fields such as
# `shutdown-grace-period`, `shutdown-grace-period-critical-pods`, and
# `image-maximum-gc-age` are intentionally absent because kubelet rejects them
# as unknown CLI flags.
VALID_KUBELET_CLI_FLAGS = frozenset({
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
})

# Validated KubeletConfiguration (kubelet.config.k8s.io/v1beta1) fields used in
# bootstrap/kubelet-config.yaml.
VALID_KUBELET_CONFIG_FIELDS = frozenset({
    "apiVersion",
    "kind",
    "imageMaximumGCAge",
    "imageMinimumGCAge",
    "imageGCHighThresholdPercent",
    "imageGCLowThresholdPercent",
    "shutdownGracePeriod",
    "shutdownGracePeriodCriticalPods",
})


def parse_simple_yaml(text: str) -> dict[str, object]:
    """Parse flat key/value and list-valued YAML without external deps."""
    data: dict[str, object] = {}
    current_list_key: str | None = None
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].rstrip()
        if not line.strip():
            continue
        if not line[0].isspace():
            key, sep, rest = line.partition(":")
            if not sep:
                raise AssertionError(f"unexpected YAML line: {raw_line!r}")
            key = key.strip()
            val = rest.strip()
            if val:
                data[key] = val
                current_list_key = None
            else:
                data[key] = []
                current_list_key = key
        else:
            stripped = line.lstrip()
            if stripped.startswith("- ") and current_list_key is not None:
                items = data[current_list_key]
                assert isinstance(items, list)
                items.append(stripped[2:].strip())
            else:
                raise AssertionError(f"unexpected indented YAML line: {raw_line!r}")
    return data


class CasePreservingConfig(configparser.ConfigParser):
    def optionxform(self, optionstr: str) -> str:
        return optionstr


class NodeStoragePolicyTests(unittest.TestCase):
    def test_journal_has_bounded_persistent_and_runtime_storage(self):
        config = CasePreservingConfig()
        config.read(ROOT / "bootstrap/journald.conf")
        self.assertEqual(dict(config["Journal"]), {
            "SystemMaxUse": "512M",
            "SystemKeepFree": "25G",
            "SystemMaxFileSize": "64M",
            "RuntimeMaxUse": "128M",
            "MaxRetentionSec": "14day",
        })

    def test_image_gc_is_earlier_than_default_and_hysteretic(self):
        config = (ROOT / "bootstrap/k3s-config.yaml").read_text()
        high_match = re.search(r"image-gc-high-threshold=(\d+)", config)
        low_match = re.search(r"image-gc-low-threshold=(\d+)", config)
        assert high_match is not None
        assert low_match is not None
        high = int(high_match[1])
        low = int(low_match[1])
        self.assertEqual((high, low), (70, 50))
        self.assertLess(low, high)
        self.assertLess(high, 85)

    def test_k3s_shared_config_is_agent_safe_and_uses_valid_kubelet_cli_flags(self):
        parsed = parse_simple_yaml((ROOT / "bootstrap/k3s-config.yaml").read_text())
        self.assertTrue(parsed, "bootstrap/k3s-config.yaml must not be empty")
        for key in parsed:
            self.assertIn(
                key,
                VALID_K3S_AGENT_TOP_LEVEL_KEYS,
                f"k3s-config.yaml key {key!r} is not accepted by `k3s agent`",
            )
            self.assertNotIn(
                key,
                VALID_K3S_SERVER_ONLY_KEYS,
                f"server-only key {key!r} belongs in bootstrap/k3s-server-config.yaml",
            )

        kubelet_args = parsed.get("kubelet-arg")
        assert isinstance(kubelet_args, list) and kubelet_args
        for entry in kubelet_args:
            flag = entry.lstrip("-").split("=", 1)[0]
            self.assertIn(
                flag,
                VALID_KUBELET_CLI_FLAGS,
                f"kubelet-arg {entry!r} is not a valid kubelet CLI flag "
                "(put KubeletConfiguration-only fields in bootstrap/kubelet-config.yaml)",
            )

    def test_k3s_server_config_holds_server_only_keys_and_installs_for_server_only(self):
        server_cfg = parse_simple_yaml(
            (ROOT / "bootstrap/k3s-server-config.yaml").read_text()
        )
        self.assertEqual(
            set(server_cfg.keys()),
            {
                "disable",
                "secrets-encryption",
                "kube-apiserver-arg",
                "kube-controller-manager-arg",
            },
        )
        for key in server_cfg:
            self.assertIn(key, VALID_K3S_SERVER_ONLY_KEYS)

        script = (ROOT / "bootstrap/bootstrap.sh").read_text()
        server_branch_idx = script.index('if [[ "$ROLE" == "server" ]]; then')
        agent_branch_idx = script.index("\nelse\n", server_branch_idx)
        install_idx = script.index('"$REPO_DIR/bootstrap/k3s-server-config.yaml"')
        self.assertGreater(install_idx, server_branch_idx)
        self.assertLess(install_idx, agent_branch_idx)
        self.assertIn("/etc/rancher/k3s/config.yaml.d/05-server.yaml", script)

    def test_kubelet_config_dropin_has_image_gc_age_and_shutdown_grace_periods(self):
        k3s_config = (ROOT / "bootstrap/k3s-config.yaml").read_text()
        self.assertIn("config=/etc/rancher/k3s/kubelet-config.yaml", k3s_config)

        kubelet_cfg = parse_simple_yaml(
            (ROOT / "bootstrap/kubelet-config.yaml").read_text()
        )
        for key in kubelet_cfg:
            self.assertIn(
                key,
                VALID_KUBELET_CONFIG_FIELDS,
                f"unexpected KubeletConfiguration key {key!r}",
            )
        self.assertEqual(kubelet_cfg.get("apiVersion"), "kubelet.config.k8s.io/v1beta1")
        self.assertEqual(kubelet_cfg.get("kind"), "KubeletConfiguration")
        self.assertEqual(kubelet_cfg.get("imageMaximumGCAge"), "24h")
        self.assertEqual(kubelet_cfg.get("shutdownGracePeriod"), "90s")
        self.assertEqual(kubelet_cfg.get("shutdownGracePeriodCriticalPods"), "30s")

        script = (ROOT / "bootstrap/bootstrap.sh").read_text()
        self.assertIn('"$REPO_DIR/bootstrap/kubelet-config.yaml"', script)
        self.assertIn("/etc/rancher/k3s/kubelet-config.yaml", script)

    def test_bootstrap_installs_dropin_without_vacuuming_user_data(self):
        script = (ROOT / "bootstrap/bootstrap.sh").read_text()
        self.assertIn('"$REPO_DIR/bootstrap/journald.conf"', script)
        self.assertIn("/etc/systemd/journald.conf.d/90-homelab-storage.conf", script)
        self.assertIn("sudo systemctl restart systemd-journald", script)
        self.assertNotIn("journalctl --vacuum", script)
        self.assertNotIn("rm -rf /var/log", script)


if __name__ == "__main__":
    unittest.main()

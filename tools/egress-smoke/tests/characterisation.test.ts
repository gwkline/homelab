import { assert, it } from "vitest";

import { egressDefaults } from "../src/config.ts";
import { buildTargets } from "../src/targets.ts";

// Golden catalogue from scripts/egress-smoke.mjs at retirement.
const expectedNames = [
  "DNS resolve4 github.com (via kube-dns)",
  "github.com:443 (git/clone/API)",
  "raw.githubusercontent.com:443 (raw/codeload)",
  "registry.npmjs.org:443 (package registry)",
  "openrouter.ai:443 (model API)",
  "kubernetes API via ClusterIP blocked",
  "kubernetes.default.svc:443 blocked",
  "kubelet on node bridge blocked",
  "API server node port (gw:6443) blocked",
  "link-local metadata blocked",
  "tailnet MagicDNS (100.100.100.100) blocked",
  "LAN target 192.168.1.1:443 blocked",
  "HTTPS GET api.github.com",
];

it("the port keeps the old probe's catalogue and order", () => {
  const targets = buildTargets(egressDefaults, "10.42.0.1");
  const names = [
    targets.dns.name,
    ...targets.tcp.map((target) => target.name),
    targets.https.name,
  ];
  assert.deepEqual(names, expectedNames);
});

it("the port keeps the old probe's hosts, ports and expectations", () => {
  const targets = buildTargets(egressDefaults, "10.42.0.1");
  assert.deepEqual(targets.tcp, [
    {
      expect: "open",
      host: "github.com",
      name: "github.com:443 (git/clone/API)",
      port: 443,
    },
    {
      expect: "open",
      host: "raw.githubusercontent.com",
      name: "raw.githubusercontent.com:443 (raw/codeload)",
      port: 443,
    },
    {
      expect: "open",
      host: "registry.npmjs.org",
      name: "registry.npmjs.org:443 (package registry)",
      port: 443,
    },
    {
      expect: "open",
      host: "openrouter.ai",
      name: "openrouter.ai:443 (model API)",
      port: 443,
    },
    {
      expect: "closed",
      host: "10.43.0.1",
      name: "kubernetes API via ClusterIP blocked",
      port: 443,
    },
    {
      expect: "closed",
      host: "kubernetes.default.svc",
      name: "kubernetes.default.svc:443 blocked",
      port: 443,
    },
    {
      expect: "closed",
      host: "10.42.0.1",
      name: "kubelet on node bridge blocked",
      port: 10_250,
    },
    {
      expect: "closed",
      host: "10.42.0.1",
      name: "API server node port (gw:6443) blocked",
      port: 6443,
    },
    {
      expect: "closed",
      host: "169.254.169.254",
      name: "link-local metadata blocked",
      port: 80,
    },
    {
      expect: "closed",
      host: "100.100.100.100",
      name: "tailnet MagicDNS (100.100.100.100) blocked",
      port: 53,
    },
    {
      expect: "closed",
      host: "192.168.1.1",
      name: "LAN target 192.168.1.1:443 blocked",
      port: 443,
    },
  ]);
  assert.equal(targets.dns.host, "github.com");
  assert.equal(targets.https.url, "https://api.github.com/zen");
});

it("uses the configured API and LAN addresses and the discovered gateway", () => {
  const targets = buildTargets(
    {
      ...egressDefaults,
      kubernetesApiHost: "10.43.1.2",
      lanHost: "192.168.0.10",
      lanPort: 6443,
    },
    "10.42.1.1"
  );
  assert.equal(
    targets.tcp.find(
      ({ name }) => name === "kubernetes API via ClusterIP blocked"
    )?.host,
    "10.43.1.2"
  );
  assert.equal(
    targets.tcp.find(({ name }) => name === "kubelet on node bridge blocked")
      ?.host,
    "10.42.1.1"
  );
  assert.deepEqual(targets.tcp.at(-1), {
    expect: "closed",
    host: "192.168.0.10",
    name: "LAN target 192.168.0.10:6443 blocked",
    port: 6443,
  });
});

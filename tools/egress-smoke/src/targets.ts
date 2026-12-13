/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Schema } from "effect";

import type { EgressSettings } from "./config.ts";

export const Expectation = Schema.Literals(["open", "closed"]);
export type Expectation = typeof Expectation.Type;

export const TcpTarget = Schema.Struct({
  expect: Expectation,
  host: Schema.String,
  name: Schema.String,
  port: Schema.Int,
});
export type TcpTarget = typeof TcpTarget.Type;

export const DnsTarget = Schema.Struct({
  host: Schema.String,
  name: Schema.String,
});
export type DnsTarget = typeof DnsTarget.Type;

export const HttpsTarget = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
});
export type HttpsTarget = typeof HttpsTarget.Type;

export const Targets = Schema.Struct({
  dns: DnsTarget,
  https: HttpsTarget,
  tcp: Schema.Array(TcpTarget),
});
export type Targets = typeof Targets.Type;

const HTTPS_PORT = 443;
const KUBELET_PORT = 10_250;
const API_SERVER_PORT = 6443;
const HTTP_PORT = 80;
const DNS_PORT = 53;
const PANEL_PORT = 3000;

// The catalogue is the old probe's, in its order: documented required
// destinations first, then every private target the sandbox and work
// policies must refuse.
export const buildTargets = (
  settings: EgressSettings,
  gateway: string
): Targets => ({
  dns: {
    host: "github.com",
    name: "DNS resolve4 github.com (via kube-dns)",
  },
  https: {
    name: "HTTPS GET api.github.com",
    url: "https://api.github.com/zen",
  },
  tcp: [
    {
      expect: "open",
      host: "github.com",
      name: "github.com:443 (git/clone/API)",
      port: HTTPS_PORT,
    },
    {
      expect: "open",
      host: "raw.githubusercontent.com",
      name: "raw.githubusercontent.com:443 (raw/codeload)",
      port: HTTPS_PORT,
    },
    {
      expect: "open",
      host: "registry.npmjs.org",
      name: "registry.npmjs.org:443 (package registry)",
      port: HTTPS_PORT,
    },
    {
      expect: "open",
      host: "openrouter.ai",
      name: "openrouter.ai:443 (model API)",
      port: HTTPS_PORT,
    },
    {
      expect: "closed",
      host: settings.kubernetesApiHost,
      name: "kubernetes API via ClusterIP blocked",
      port: HTTPS_PORT,
    },
    {
      expect: "closed",
      host: "kubernetes.default.svc",
      name: "kubernetes.default.svc:443 blocked",
      port: HTTPS_PORT,
    },
    {
      expect: "closed",
      host: gateway,
      name: "kubelet on node bridge blocked",
      port: KUBELET_PORT,
    },
    {
      expect: "closed",
      host: gateway,
      name: "API server node port (gw:6443) blocked",
      port: API_SERVER_PORT,
    },
    {
      expect: "closed",
      host: "169.254.169.254",
      name: "link-local metadata blocked",
      port: HTTP_PORT,
    },
    {
      expect: "closed",
      host: "100.100.100.100",
      name: "tailnet MagicDNS (100.100.100.100) blocked",
      port: DNS_PORT,
    },
    {
      expect: "closed",
      host: "panel-http.agents.svc.cluster.local",
      name: "panel service (agents ns) blocked",
      port: PANEL_PORT,
    },
    {
      expect: "closed",
      host: settings.lanHost,
      name: `LAN target ${settings.lanHost}:${settings.lanPort} blocked`,
      port: settings.lanPort,
    },
  ],
});

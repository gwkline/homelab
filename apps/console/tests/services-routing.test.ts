import { it } from "@effect/vitest";
import type { ServicesWatch } from "@homelab/api/services";
import type { IngressBackend } from "@homelab/domain/ingress";
import type { Service } from "@homelab/domain/service";
import { assert } from "vitest";

import {
  ingressBackendState,
  routeAddress,
  routeMappingAvailability,
  routePort,
  routePodReadiness,
  routesToService,
} from "../web/src/services/services-routing.ts";

const service = (namespace: string): Service => ({
  clusterIp: "10.0.0.1",
  clusterIps: ["10.0.0.1"],
  created: "2026-12-01T00:00:00Z",
  externalIps: [],
  externalName: null,
  externalTrafficPolicy: null,
  internalTrafficPolicy: "Cluster",
  ipFamilies: ["IPv4"],
  ipFamilyPolicy: "SingleStack",
  loadBalancer: [],
  name: "api",
  namespace,
  ports: [
    {
      name: "http",
      nodePort: null,
      port: 80,
      protocol: "TCP",
      targetPort: 8080,
    },
  ],
  selector: { app: "api" },
  sessionAffinity: "None",
  type: "ClusterIP",
});

const route = (overrides: Partial<IngressBackend> = {}): IngressBackend => ({
  host: "api.example.test",
  path: "/v1",
  pathType: "Prefix",
  portName: "http",
  portNumber: null,
  service: "api",
  ...overrides,
});

const ingress = (namespace: string, backend: IngressBackend) => ({
  ingress: {
    backends: [backend],
    created: "2026-12-01T00:00:00Z",
    hostname: null,
    hosts: [backend.host ?? ""],
    ingressClass: "tailscale" as const,
    name: "front-door",
    namespace,
    tags: [],
  },
  routes: [backend],
});

const watch = (services: readonly Service[]): ServicesWatch => ({
  ingresses: [ingress("agents", route()), ingress("sandbox", route())],
  ingressesStatus: "live",
  lastUpdatedAt: "2026-12-01T00:00:00Z",
  podsStatus: "live",
  services: services.map((entry) => ({ pods: [], service: entry })),
  servicesStatus: "live",
  since: "2026-12-01T00:00:00Z",
  status: "live",
});

it("routes match exact namespace and service identity, including duplicate names", () => {
  const observed = watch([service("agents"), service("sandbox")]);
  const matches = routesToService(service("agents"), observed.ingresses);
  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.ingress.namespace, "agents");
  assert.equal(matches[0]?.route.service, "api");
  assert.equal(
    ingressBackendState(observed, "agents", route()).service?.namespace,
    "agents"
  );
});

it("formats route paths and resolves named and numbered Service ports", () => {
  const api = service("agents");
  assert.equal(routeAddress(route()), "api.example.test/v1 (Prefix)");
  assert.equal(routePort(route(), api, "live"), "http · 80/TCP → 8080");
  assert.equal(
    routePort(route({ portName: null, portNumber: 80 }), api, "live"),
    "http · 80/TCP → 8080"
  );
  assert.equal(
    routePort(route({ portName: null, portNumber: null }), api, "live"),
    "Ingress backend port not specified"
  );
  assert.match(
    routePort(route({ portNumber: 8080, portName: null }), api, "live"),
    /^Unmapped:/u
  );
});

it("keeps absent, denied and stale mappings distinct", () => {
  const observed = watch([service("agents")]);
  assert.equal(
    ingressBackendState(observed, "sandbox", route()).state,
    "unmapped"
  );
  assert.equal(
    ingressBackendState(
      { ...observed, servicesStatus: "reconnecting" },
      "sandbox",
      route()
    ).state,
    "unknown"
  );
  assert.equal(
    ingressBackendState(
      { ...observed, servicesStatus: "permission-denied" },
      "sandbox",
      route()
    ).state,
    "unknown"
  );
  assert.equal(
    routeMappingAvailability("permission-denied", "live"),
    "Ingress access denied; host and path routing is unavailable."
  );
  assert.match(
    routeMappingAvailability("reconnecting", "live") ?? "",
    /stale or reconnecting/u
  );
  assert.match(
    routePort(
      route({ portNumber: 999, portName: null }),
      service("agents"),
      "reconnecting"
    ),
    /^Unknown:/u
  );
});

it("distinguishes selectorless, unknown, and zero-ready route observations", () => {
  const api = service("agents");
  assert.equal(
    routePodReadiness({ ...api, selector: {} }, "live", true, 0),
    "No selector"
  );
  assert.equal(
    routePodReadiness(api, "permission-denied", false, 0),
    "Readiness unknown · permission-denied"
  );
  assert.equal(routePodReadiness(api, "live", false, 0), "Readiness unknown");
  assert.equal(routePodReadiness(api, "live", true, null), "Readiness unknown");
  assert.equal(routePodReadiness(api, "live", true, 0), "0 ready");
  assert.equal(routePodReadiness(api, "live", true, 2), "2 ready");
});

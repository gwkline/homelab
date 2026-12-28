import { readFileSync } from "node:fs";

import { describe, expect, it } from "@effect/vitest";
import { stringify } from "yaml";

import { prepareRebuildRouteAudit } from "../src/rebuild-route-audit.ts";

const object = (
  kind: string,
  name: string,
  spec = {},
  namespace = "agents"
) => ({
  kind,
  metadata: { name, namespace },
  spec,
});

const backend = (name: string) => ({ service: { name } });
const route = (name: string) =>
  object("Ingress", name, { defaultBackend: backend(name) });
const service = (name: string, namespace = "agents") =>
  object("Service", name, {}, namespace);
const live = (...items: readonly unknown[]) =>
  JSON.stringify({ items, kind: "List" });

describe("exact rebuild route audit", () => {
  it("does not use a different headless Service or a different namespace for a retired default backend", () => {
    const headless = object("Service", "cloudbeaver-headless", {
      clusterIP: "None",
    });
    const findings = prepareRebuildRouteAudit("").routes(
      live(route("cloudbeaver"), headless, service("cloudbeaver", "work"))
    );
    expect(findings).toContainEqual({
      detail:
        "Ingress/agents/cloudbeaver defaultBackend -> Service/agents/cloudbeaver (Service is not rendered; retired identities)",
      status: "missing_backend",
    });
  });

  it("looks up every rule backend and accepts a healthy exact match", () => {
    const ingress = object("Ingress", "console", {
      rules: [
        { http: { paths: [{ backend: backend("console") }] } },
        { http: { paths: [{ backend: backend("another-console-route") }] } },
      ],
    });
    const audit = prepareRebuildRouteAudit(stringify(ingress));
    expect(audit.routes(live(ingress, service("console")))).toEqual([
      {
        detail:
          "Ingress/agents/console rules[1].paths[0] -> Service/agents/another-console-route (Service is not rendered)",
        status: "missing_backend",
      },
    ]);
    expect(
      audit.routes(
        live(ingress, service("console"), service("another-console-route"))
      )
    ).toEqual([]);
  });

  it("flags live and rendered reuse and prioritizes pending deletion", () => {
    const ingress = route("grafana");
    const reused = service("grafana");
    const terminating = {
      ...reused,
      metadata: {
        ...reused.metadata,
        deletionTimestamp: "2026-01-01T00:00:00Z",
      },
    };
    const audit = prepareRebuildRouteAudit("");
    expect(audit.routes(live(ingress, reused))).toMatchObject([
      { status: "reused_identity" },
    ]);
    expect(audit.routes(live(ingress, terminating))).toMatchObject([
      { status: "pending_deletion" },
    ]);
    expect(
      audit.routes(live({ ...ingress, metadata: terminating.metadata }))
    ).toMatchObject([{ status: "pending_deletion" }]);
    const rendered = prepareRebuildRouteAudit(stringify(reused));
    expect(rendered.routes(live(ingress))).toMatchObject([
      { status: "reused_identity" },
    ]);
    expect(rendered.routes(live())).toEqual([
      {
        detail: "Service/agents/grafana (rendered but not live)",
        status: "reused_identity",
      },
    ]);
  });

  it("detects another Ingress, governing headless Service, selected pods and endpoints as live dependencies", () => {
    const plot = route("grafana");
    const other = object("Ingress", "console", {
      defaultBackend: backend("grafana"),
    });
    const selected = object("Service", "grafana", {
      selector: { app: "dashboards" },
    });
    const pod = {
      kind: "Pod",
      metadata: {
        labels: { app: "dashboards" },
        name: "dashboards-0",
        namespace: "agents",
      },
    };
    const slice = {
      endpoints: [{ addresses: ["10.42.0.3"] }],
      kind: "EndpointSlice",
      metadata: {
        labels: { "kubernetes.io/service-name": "grafana" },
        name: "grafana-test",
        namespace: "agents",
      },
    };
    const audit = prepareRebuildRouteAudit("");
    for (const [consumer, key] of [
      [other, "Ingress/agents/console"],
      [pod, "Pod/agents/dashboards-0"],
      [slice, "EndpointSlice/agents/grafana-test"],
    ] as const) {
      expect(audit.routes(live(plot, selected, consumer))).toContainEqual({
        detail: `Ingress/agents/grafana defaultBackend -> Service/agents/grafana (referenced by ${key})`,
        status: "still_live_dependency",
      });
    }
    const statefulSet = object("StatefulSet", "cloudbeaver", {
      serviceName: "cloudbeaver-headless",
    });
    expect(
      audit.routes(live(service("cloudbeaver-headless"), statefulSet))
    ).toEqual([
      {
        detail:
          "Service/agents/cloudbeaver-headless (referenced by StatefulSet/agents/cloudbeaver)",
        status: "still_live_dependency",
      },
    ]);
  });

  it("reports an unknown retired backend and rejects invalid snapshots", () => {
    const audit = prepareRebuildRouteAudit("");
    const retired = object("Ingress", "headlamp", {
      defaultBackend: { resource: { name: "custom", kind: "StorageBucket" } },
    });
    expect(audit.routes(live(retired))).toEqual([
      {
        detail: "Ingress/agents/headlamp defaultBackend -> no Service",
        status: "unknown",
      },
    ]);
    expect(() => audit.routes("")).toThrow();
    expect(() => prepareRebuildRouteAudit("metadata: [")).toThrow();
  });

  it("reports legacy pod selectors without treating shared policies as retired objects", () => {
    const read = (path: string) =>
      readFileSync(new URL(`../../../${path}`, import.meta.url), "utf-8");
    const standalone = object("NetworkPolicy", "headlamp-kube-api", {
      podSelector: { matchLabels: { app: "headlamp" } },
    });
    const desired = [
      read("deploy/policies/base/networkpolicy.yaml"),
      read("deploy/postgres/base/netpol.yaml"),
      stringify(standalone),
    ].join("\n---\n");
    expect(prepareRebuildRouteAudit(desired).policies).toEqual([
      {
        apps: ["cloudbeaver", "grafana", "headlamp"],
        key: "NetworkPolicy/agents/agents-egress-default",
        scope: "shared/unverified",
      },
      {
        apps: ["cloudbeaver"],
        key: "NetworkPolicy/database/allow-sql-clients",
        scope: "shared/unverified",
      },
      {
        apps: ["headlamp"],
        key: "NetworkPolicy/agents/headlamp-kube-api",
        scope: "standalone retired identity",
      },
    ]);
  });
});

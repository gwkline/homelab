import { describe, expect, it } from "vitest";

import { serviceOf } from "../web/src/service-catalog.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "../web/src/workloads/workloads-search.ts";

describe("the service catalog", () => {
  it.each([
    ["console", "agents", "Console"],
    ["work-t3code", "work", "Work T3 Code"],
    ["immich-server", "photos", "Photos (Immich)"],
    ["grafana", "agents", "Grafana"],
    ["knowledge-retrieval", "agents", "Knowledge Retrieval"],
  ])("describes the %s app", (name, namespace, displayName) => {
    expect(serviceOf({ name, namespace })).toEqual({
      category: "app",
      description: expect.stringMatching(/\.$/u),
      displayName,
    });
  });

  it.each([
    ["ts-work-t3code-0-qdh72", "tailscale", "Tailscale Proxy"],
    ["ts-console-b3xyz", "agents", "Tailscale Proxy"],
    ["operator", "tailscale", "Tailscale Operator"],
    ["victoriametrics", "agents", "VictoriaMetrics"],
    ["node-exporter", "kube-system", "Node Exporter"],
    ["immich-cache", "photos", "Immich Cache"],
  ])("describes %s as infrastructure", (name, namespace, displayName) => {
    expect(serviceOf({ name, namespace })).toEqual({
      category: "infrastructure",
      description: expect.stringMatching(/\.$/u),
      displayName,
    });
  });

  it.each(["kube-system", "cnpg-system", "external-secrets", "tailscale"])(
    "hides unrecognized plumbing in %s without inventing details",
    (namespace) => {
      expect(serviceOf({ name: "new-controller", namespace })).toEqual({
        category: "infrastructure",
        displayName: "new-controller",
      });
    }
  );

  it("keeps unknown workloads visible and named as observed", () => {
    expect(serviceOf({ name: "new-controller", namespace: "apps" })).toEqual({
      category: "app",
      displayName: "new-controller",
    });
  });

  it("classifies scheduled runs of known jobs without treating an identical deployment as a run", () => {
    const run = { name: "deployer-29912345", namespace: "agents" };
    expect(serviceOf({ ...run, kind: "Job" }).category).toBe("infrastructure");
    expect(serviceOf({ ...run, kind: "Deployment" })).toEqual({
      category: "app",
      displayName: run.name,
    });
  });

  it("uses the observed owner of a revision instead of guessing from its name", () => {
    const revision = { name: "external-secrets-8f49b", namespace: "agents" };
    expect(serviceOf(revision, "external-secrets")).toEqual(
      serviceOf({ ...revision, name: "external-secrets" })
    );
    expect(serviceOf(revision).category).toBe("app");
  });
});

it("restores the Apps infrastructure preference and ignores unsupported values", () => {
  const state = { infra: "all" as const, revisions: "all" as const };
  expect(decodeWorkloadsSearch(encodeWorkloadsSearch(state))).toEqual(state);
  expect(decodeWorkloadsSearch("infra=unsupported")).toEqual({});
});

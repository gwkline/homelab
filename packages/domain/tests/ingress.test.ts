import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { IngressJson, ingressFromJson } from "../src/ingress.ts";

const decode = Schema.decodeUnknownResult(IngressJson);

const project = (sample: unknown) =>
  ingressFromJson(Result.getOrThrow(decode(sample)));

// Derived from the committed panel Ingress manifest
// (deploy/panel/base) with the operator's status shape; the live API is
// unreachable from this host (the SP-25 refusal), so the manifest is
// the ground truth. The panel Ingress carries a single default backend
// and one TLS host, and the operator has assigned a hostname.
const panel = {
  metadata: {
    annotations: { "tailscale.com/tags": "tag:k8s-operator" },
    creationTimestamp: "2026-11-19T10:04:00Z",
    name: "panel",
    namespace: "agents",
  },
  spec: {
    defaultBackend: {
      service: { name: "panel-http", port: { number: 3001 } },
    },
    ingressClassName: "tailscale",
    tls: [{ hosts: ["panel"] }],
  },
  status: {
    loadBalancer: { ingress: [{ hostname: "panel.tailtest.example" }] },
  },
};

// A rules-shaped Ingress whose backend names its Service port, so the
// projection has to keep the name instead of inventing a number.
const namedPort = {
  metadata: {
    annotations: undefined,
    creationTimestamp: "2026-12-01T08:00:00Z",
    name: "knowledge",
    namespace: "agents",
  },
  spec: {
    ingressClassName: "tailscale",
    rules: [
      {
        host: "knowledge",
        http: {
          paths: [
            {
              backend: {
                service: { name: "knowledge-http", port: { name: "http" } },
              },
              path: "/",
              pathType: "Prefix",
            },
          ],
        },
      },
    ],
    tls: [{ hosts: ["knowledge"] }],
  },
};

it("a real panel Ingress decodes into its tailnet details", () => {
  assert.deepEqual(project(panel), {
    backends: [{ portName: null, portNumber: 3001, service: "panel-http" }],
    created: "2026-11-19T10:04:00Z",
    hosts: ["panel"],
    hostname: "panel.tailtest.example",
    ingressClass: "tailscale",
    name: "panel",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  });
});

it("a missing status leaves the hostname absent rather than inventing one", () => {
  const pending = { ...panel, status: undefined };
  assert.equal(project(pending).hostname, null);
});

it("a rules-shaped Ingress flattens its paths and keeps a named port", () => {
  assert.deepEqual(project(namedPort).backends, [
    { portName: "http", portNumber: null, service: "knowledge-http" },
  ]);
});

it("the tags annotation splits into individual tags and drops empties", () => {
  const tagged = {
    ...panel,
    metadata: {
      ...panel.metadata,
      annotations: { "tailscale.com/tags": " tag:k8s-operator, ,tag:homelab " },
    },
  };
  assert.deepEqual(project(tagged).tags, ["tag:k8s-operator", "tag:homelab"]);
});

it("an Ingress with no tags annotation carries no tags", () => {
  assert.deepEqual(project(namedPort).tags, []);
});

it("a rule host stands in for TLS hosts when TLS is not configured", () => {
  const noTls = { ...namedPort, spec: { ...namedPort.spec, tls: undefined } };
  assert.deepEqual(project(noTls).hosts, ["knowledge"]);
});

it("an Ingress class the console cannot serve is rejected", () => {
  const foreign = {
    ...panel,
    spec: { ...panel.spec, ingressClassName: "nginx" },
  };
  assert.isTrue(Result.isFailure(decode(foreign)));
});

it("a path type outside the API's set is rejected", () => {
  const wrong = {
    ...namedPort,
    spec: {
      ...namedPort.spec,
      rules: [
        {
          ...namedPort.spec.rules[0],
          http: {
            paths: [
              {
                ...namedPort.spec.rules[0]?.http.paths[0],
                pathType: "Regex",
              },
            ],
          },
        },
      ],
    },
  };
  assert.isTrue(Result.isFailure(decode(wrong)));
});

it("an Ingress without a name is rejected", () => {
  const nameless = {
    ...panel,
    metadata: { ...panel.metadata, name: undefined },
  };
  assert.isTrue(Result.isFailure(decode(nameless)));
});

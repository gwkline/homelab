import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { IngressJson, ingressFromJson } from "../src/ingress.ts";

const decode = Schema.decodeUnknownResult(IngressJson);

const project = (sample: unknown) =>
  ingressFromJson(Result.getOrThrow(decode(sample)));

// Derived from the committed Console Ingress manifest
// (deploy/console/base) with the operator's status shape; the live API is
// unreachable from this host (the SP-25 refusal), so the manifest is
// the ground truth. The Console Ingress carries a single default backend
// and one TLS host, and the operator has assigned a hostname.
const panel = {
  metadata: {
    annotations: { "tailscale.com/tags": "tag:k8s-operator" },
    creationTimestamp: "2026-11-19T10:04:00Z",
    name: "console",
    namespace: "agents",
  },
  spec: {
    defaultBackend: {
      service: { name: "console-http", port: { number: 8788 } },
    },
    ingressClassName: "tailscale",
    tls: [{ hosts: ["console"] }],
  },
  status: {
    loadBalancer: { ingress: [{ hostname: "console.tailtest.example" }] },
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

it("a real Console Ingress decodes into its tailnet details", () => {
  assert.deepEqual(project(panel), {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 8788,
        service: "console-http",
      },
    ],
    created: "2026-11-19T10:04:00Z",
    hosts: ["console"],
    hostname: "console.tailtest.example",
    ingressClass: "tailscale",
    name: "console",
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
    {
      host: "knowledge",
      path: "/",
      pathType: "Prefix",
      portName: "http",
      portNumber: null,
      service: "knowledge-http",
    },
  ]);
});

it("keeps a default backend beside path-specific Ingress backends", () => {
  const withFallback = {
    ...namedPort,
    spec: {
      ...namedPort.spec,
      defaultBackend: {
        service: { name: "fallback", port: { number: 8080 } },
      },
    },
  };
  assert.deepEqual(
    project(withFallback).backends.map(({ service, path }) => ({
      path,
      service,
    })),
    [
      { path: null, service: "fallback" },
      { path: "/", service: "knowledge-http" },
    ]
  );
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

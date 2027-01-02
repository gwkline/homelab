import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";
import { assert } from "vitest";

import type { K8sObject } from "../../../scripts/ci/verify-checks.ts";
import {
  checkTailnetExposure,
  isTailnetValid,
  parseRenderedYaml,
} from "../../../scripts/ci/verify-checks.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const liveLayer = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

const mutate = <T>(base: T, fn: (draft: T) => void): T => {
  const copy = structuredClone(base);
  fn(copy);
  return copy;
};

const withTag = (doc: K8sObject, tag: string): K8sObject => {
  const copy = structuredClone(doc);
  const metadata = { ...copy.metadata };
  metadata.annotations = { ...metadata.annotations, "tailscale.com/tags": tag };
  return { ...copy, metadata };
};

const buildGoldenFixtures = (): {
  readonly invalid: readonly {
    readonly doc: K8sObject;
    readonly name: string;
  }[];
  readonly valid: readonly { readonly doc: K8sObject; readonly name: string }[];
} => {
  const photos: K8sObject = withTag(
    {
      kind: "Ingress",
      metadata: { name: "photos", namespace: "photos" },
      spec: {
        defaultBackend: {
          service: { name: "immich-server", port: { number: 2283 } },
        },
        ingressClassName: "tailscale",
        tls: [{ hosts: ["photos"] }],
      },
    },
    "tag:photos"
  );

  const consoleIngress: K8sObject = withTag(
    {
      ...structuredClone(photos),
      metadata: {
        ...structuredClone(photos.metadata),
        name: "console",
        namespace: "agents",
      },
      spec: {
        ...structuredClone(photos.spec),
        tls: [{ hosts: ["console"] }],
      },
    },
    "tag:k8s-operator"
  );

  const tailscaleService: K8sObject = {
    kind: "Service",
    metadata: {
      annotations: {
        "tailscale.com/hostname": "executor",
        "tailscale.com/tags": "tag:k8s-operator",
      },
    },
    spec: { loadBalancerClass: "tailscale" },
  };

  const internalService: K8sObject = {
    kind: "Service",
    metadata: { namespace: "photos" },
    spec: { ports: [{ port: 2283 }], type: "ClusterIP" },
  };

  const valid = [
    { doc: photos, name: "dedicated photos ingress" },
    { doc: internalService, name: "internal photos ClusterIP service" },
    { doc: consoleIngress, name: "operator-tagged console ingress" },
    { doc: tailscaleService, name: "operator-tagged tailscale service" },
    { doc: { kind: "ConfigMap" }, name: "unrelated ConfigMap" },
  ];

  const invalid: readonly { readonly doc: K8sObject; readonly name: string }[] =
    [
      {
        doc: mutate(consoleIngress, (d) => {
          if (d.metadata?.annotations) {
            d.metadata.annotations["tailscale.com/proxy-class"] =
              "homelab-core-standalone";
            d.metadata.annotations["tailscale.com/proxy-group"] =
              "homelab-ingress";
          }
        }),
        name: "ingress with both a standalone class and a proxy group",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.metadata) {
            (d.metadata as Record<string, unknown>).namespace = "agents";
          }
        }),
        name: "photos ingress in agents namespace",
      },
      {
        doc: withTag(
          mutate(photos, (d) => {
            if (d.metadata) {
              (d.metadata as Record<string, unknown>).name = "other";
            }
            if (d.spec) {
              d.spec.tls = [{ hosts: ["other"] }];
            }
          }),
          "tag:k8s-operator"
        ),
        name: "other ingress in photos namespace",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.metadata) {
            (d.metadata as Record<string, unknown>).name = "public";
            delete (d.metadata as Record<string, unknown>).annotations;
          }
          if (d.spec) {
            d.spec.ingressClassName = "nginx";
          }
        }),
        name: "nginx ingress in photos namespace",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.metadata?.annotations) {
            d.metadata.annotations["kubernetes.io/ingress.class"] = "nginx";
          }
        }),
        name: "photos ingress with extra ingress.class annotation",
      },
      {
        doc: mutate(internalService, (d) => {
          if (d.spec) {
            d.spec.type = "NodePort";
          }
        }),
        name: "photos NodePort service",
      },
      {
        doc: mutate(internalService, (d) => {
          if (d.spec) {
            d.spec.type = "LoadBalancer";
          }
        }),
        name: "photos LoadBalancer service",
      },
      {
        doc: mutate(internalService, (d) => {
          if (d.spec) {
            d.spec.externalIPs = ["192.0.2.1"];
          }
        }),
        name: "photos service with externalIPs",
      },
      {
        doc: mutate(internalService, (d) => {
          if (d.spec) {
            d.spec.externalIPs = "192.0.2.1";
          }
        }),
        name: "photos service with malformed externalIPs",
      },
      {
        doc: {
          kind: "ConfigMap",
          metadata: { annotations: { "tailscale.com/tags": 42 } },
        },
        name: "unrelated resource with malformed Tailnet tags",
      },
      {
        doc: mutate(internalService, (d) => {
          if (d.metadata) {
            (d.metadata as Record<string, unknown>).annotations = {
              "tailscale.com/expose": "true",
              "tailscale.com/hostname": "other",
              "tailscale.com/tags": "tag:k8s-operator",
            };
          }
        }),
        name: "photos service with tailscale.com/expose",
      },
      {
        doc: mutate(internalService, (d) => {
          if (d.spec) {
            d.spec.ports = [{ nodePort: 30_001, port: 2283 }];
          }
        }),
        name: "photos service with nodePort",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.metadata) {
            (d.metadata as Record<string, unknown>).name = "other";
          }
        }),
        name: "photos ingress with wrong name",
      },
      {
        doc: withTag(photos, "tag:k8s-operator"),
        name: "photos ingress with operator tag",
      },
      {
        doc: withTag(photos, "tag:photos,tag:k8s-operator"),
        name: "photos ingress with combined tags",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.spec) {
            d.spec.defaultBackend = {
              service: { name: "admin", port: { number: 2283 } },
            };
          }
        }),
        name: "photos ingress with wrong backend service",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.spec) {
            d.spec.rules = [{}];
          }
        }),
        name: "photos ingress with extra rules",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.metadata?.annotations) {
            d.metadata.annotations["tailscale.com/funnel"] = "true";
          }
        }),
        name: "photos ingress with funnel annotation",
      },
      {
        doc: mutate(photos, (d) => {
          if (d.metadata?.annotations) {
            d.metadata.annotations["tailscale.com/proxy-group"] = "shared";
          }
        }),
        name: "photos ingress with proxy-group annotation",
      },
      {
        doc: withTag(consoleIngress, "tag:photos"),
        name: "console ingress with photos tag",
      },
      {
        doc: withTag(consoleIngress, "tag:k8s-operator,tag:photos"),
        name: "console ingress with combined tags",
      },
      {
        doc: mutate(consoleIngress, (d) => {
          if (d.metadata) {
            delete (d.metadata as Record<string, unknown>).annotations;
            (d.metadata as Record<string, unknown>).labels = {
              "tailscale.com/tags": "tag:k8s-operator",
            };
          }
        }),
        name: "console ingress with tag in labels instead of annotations",
      },
      {
        doc: mutate(consoleIngress, (d) => {
          if (d.spec) {
            d.spec.tls = [];
          }
        }),
        name: "console ingress with empty tls",
      },
      {
        doc: mutate(consoleIngress, (d) => {
          if (d.spec) {
            d.spec.tls = [{ hosts: ["console", "console.example.invalid"] }];
          }
        }),
        name: "console ingress with a short hostname and an extra FQDN",
      },
      {
        doc: withTag(tailscaleService, "tag:photos"),
        name: "tailscale service with photos tag",
      },
      {
        doc: mutate(tailscaleService, (d) => {
          if (d.metadata?.annotations) {
            delete d.metadata.annotations["tailscale.com/hostname"];
          }
        }),
        name: "tailscale service missing hostname annotation",
      },
    ];

  return { invalid, valid };
};

const renderKustomize = Effect.fn("renderKustomize")(function* renderKustomize(
  dir: string
) {
  const proc = yield* Process;
  const result = yield* proc
    .run({
      args: ["kustomize", dir],
      command: "kubectl",
      cwd: REPO_ROOT,
      env: { KUBECONFIG: "/dev/null" },
      maxOutputBytes: 16 * 1024 * 1024,
    })
    .pipe(Effect.flatMap(expectSuccess));
  return parseRenderedYaml(result.stdout);
});

it("enforces the Tailnet exposure contract for valid and invalid fixtures", () => {
  const { invalid, valid } = buildGoldenFixtures();
  for (const { doc, name } of valid) {
    assert.isTrue(isTailnetValid(doc), name);
  }
  for (const { doc, name } of invalid) {
    assert.isFalse(isTailnetValid(doc), name);
  }
});

it.live(
  "offline renders of clusters/home and trials pass Tailnet exposure rules",
  () =>
    Effect.gen(function* verifyRenderedExposure() {
      const targets = [
        "clusters/home",
        "deploy/console/trial",
        "deploy/console/trial/egress-opt-in",
        "deploy/console/trial/photos",
        "deploy/hermes/trial/desktop-standalone-ingress",
      ];
      for (const target of targets) {
        const docs = yield* renderKustomize(target);
        assert.isNotEmpty(docs, `${target} rendered no manifests`);
        assert.deepEqual(checkTailnetExposure(docs), [], target);
      }
    }).pipe(Effect.provide(liveLayer)),
  15_000
);

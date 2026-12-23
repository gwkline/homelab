// Tailnet-only exposure contract and golden parity with scripts/tailnet.jq.
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Predicate, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { assert } from "vitest";
import YAML from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const liveLayer = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

interface K8sObject {
  readonly kind?: string;
  readonly metadata?: {
    readonly annotations?: Record<string, unknown>;
    readonly labels?: Record<string, unknown>;
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly spec?: Record<string, unknown>;
}

const isK8sObject = (value: unknown): value is K8sObject =>
  Predicate.isObject(value);

const asArray = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const asObject = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? (value as Record<string, unknown>) : {};

const TAILNET_HOSTNAME_PATTERN = /^[a-z0-9-]+$/u;

const EXPECTED_PHOTOS_SPEC = {
  defaultBackend: {
    service: { name: "immich-server", port: { number: 2283 } },
  },
  ingressClassName: "tailscale",
  tls: [{ hosts: ["photos"] }],
};

const isValidPhotosIngress = (
  doc: K8sObject,
  annotations: Record<string, unknown>,
  spec: Record<string, unknown>
): boolean =>
  doc.metadata?.name === "photos" &&
  isDeepStrictEqual(annotations, { "tailscale.com/tags": "tag:photos" }) &&
  isDeepStrictEqual(spec, EXPECTED_PHOTOS_SPEC);

const isValidPhotosService = (
  annotations: Record<string, unknown>,
  spec: Record<string, unknown>
): boolean => {
  const externalIPs = spec.externalIPs ?? [];
  return (
    isDeepStrictEqual(annotations, {}) &&
    spec.type === "ClusterIP" &&
    isDeepStrictEqual(externalIPs, []) &&
    (spec.loadBalancerClass === undefined || spec.loadBalancerClass === null) &&
    asArray(spec.ports).every((port) => {
      const p = asObject(port);
      return p.nodePort === undefined || p.nodePort === null;
    })
  );
};

const isValidTailscaleIngress = (
  tags: unknown,
  spec: Record<string, unknown>
): boolean => {
  const hosts = asArray(spec.tls).flatMap((entry) =>
    asArray(asObject(entry).hosts)
  );
  return (
    tags === "tag:k8s-operator" &&
    hosts.some(
      (host) => typeof host === "string" && TAILNET_HOSTNAME_PATTERN.test(host)
    ) &&
    hosts.every((host) => host !== "photos")
  );
};

const isValidTailscaleService = (
  tags: unknown,
  annotations: Record<string, unknown>
): boolean => {
  const hostname = annotations["tailscale.com/hostname"];
  return (
    tags === "tag:k8s-operator" &&
    typeof hostname === "string" &&
    TAILNET_HOSTNAME_PATTERN.test(hostname) &&
    hostname !== "photos"
  );
};

// Direct TypeScript equivalent of scripts/tailnet.jq `tailnet_valid`.
const isTailnetValid = (doc: K8sObject): boolean => {
  const annotations = asObject(doc.metadata?.annotations);
  const rawTags = annotations["tailscale.com/tags"];
  const tags =
    rawTags === undefined || rawTags === null || rawTags === false
      ? ""
      : rawTags;
  const spec = asObject(doc.spec);
  const isPhotos = doc.metadata?.namespace === "photos";
  const isIngress =
    doc.kind === "Ingress" && spec.ingressClassName === "tailscale";
  const isService =
    doc.kind === "Service" &&
    (spec.loadBalancerClass === "tailscale" ||
      annotations["tailscale.com/expose"] === "true");

  if (Object.hasOwn(annotations, "tailscale.com/funnel")) {
    return false;
  }
  if (isPhotos && doc.kind === "Ingress") {
    return isValidPhotosIngress(doc, annotations, spec);
  }
  if (isPhotos && doc.kind === "Service") {
    return isValidPhotosService(annotations, spec);
  }
  if (isIngress) {
    return isValidTailscaleIngress(tags, spec);
  }
  if (isService) {
    return isValidTailscaleService(tags, annotations);
  }
  return tags === "";
};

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

const evaluateWithJq = Effect.fn("evaluateWithJq")(function* evaluateWithJq(
  docs: readonly K8sObject[]
) {
  const spawner = yield* ChildProcessSpawner;
  const cmd = ChildProcess.make(
    "jq",
    ["-L", "scripts", 'include "tailnet"; map(tailnet_valid)'],
    {
      cwd: REPO_ROOT,
      stdin: Stream.encodeText(Stream.make(JSON.stringify(docs))),
    }
  );
  const stdout = yield* Effect.scoped(
    Effect.gen(function* runJq() {
      const handle = yield* spawner.spawn(cmd);
      const [exitCode, out, err] = yield* Effect.all(
        [
          handle.exitCode,
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
        ],
        { concurrency: "unbounded" }
      );
      if (exitCode !== 0) {
        return yield* Effect.fail(
          new Error(`jq exited with ${exitCode}: ${err}`)
        );
      }
      return out;
    })
  );
  return JSON.parse(stdout) as boolean[];
});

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
  return YAML.parseAllDocuments(result.stdout)
    .map((doc) => doc.toJS() as unknown)
    .filter(isK8sObject);
});

it.live(
  "golden valid and invalid fixtures match scripts/tailnet.jq identically",
  () =>
    Effect.gen(function* verifyGoldenFixtures() {
      const { invalid, valid } = buildGoldenFixtures();
      const all = [
        ...valid.map((entry) => ({ ...entry, expected: true })),
        ...invalid.map((entry) => ({ ...entry, expected: false })),
      ];
      const jqResults = yield* evaluateWithJq(all.map((entry) => entry.doc));
      assert.lengthOf(jqResults, all.length);
      for (const [index, entry] of all.entries()) {
        assert.equal(
          isTailnetValid(entry.doc),
          entry.expected,
          `TS tailnetValid mismatch for: ${entry.name}`
        );
        assert.equal(
          jqResults[index],
          entry.expected,
          `jq tailnet_valid mismatch for: ${entry.name}`
        );
      }
    }).pipe(Effect.provide(liveLayer))
);

it.live(
  "offline renders of clusters/home and Console trials pass Tailnet exposure rules",
  () =>
    Effect.gen(function* verifyRenderedExposure() {
      const targets = [
        "clusters/home",
        "deploy/console/trial",
        "deploy/console/trial/egress-opt-in",
        "deploy/console/trial/photos",
      ];
      for (const target of targets) {
        const docs = yield* renderKustomize(target);
        assert.isNotEmpty(docs, `${target} rendered no manifests`);
        const jqResults = yield* evaluateWithJq(docs);
        for (const [index, doc] of docs.entries()) {
          const label = `${target}: ${doc.kind}/${doc.metadata?.namespace ?? ""}/${doc.metadata?.name ?? ""}`;
          assert.isTrue(isTailnetValid(doc), `TS rejected ${label}`);
          assert.isTrue(jqResults[index], `jq rejected ${label}`);
        }
      }
    }).pipe(Effect.provide(liveLayer))
);

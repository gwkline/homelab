import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { assert } from "vitest";

import type { Resource } from "./fixtures.ts";
import {
  exactlyOne,
  fixtureLayer,
  readManifest,
  record,
  render,
} from "./fixtures.ts";

const photosIngress = {
  ingressClassName: "tailscale",
  tls: [{ hosts: ["photos"] }],
  defaultBackend: {
    service: { name: "immich-server", port: { number: 2283 } },
  },
};
const optionalPorts = Schema.decodeUnknownSync(
  Schema.optional(Schema.Array(record))
);
const tlsHosts = Schema.decodeUnknownSync(
  Schema.optional(
    Schema.Array(
      Schema.Struct({ hosts: Schema.optionalKey(Schema.Array(Schema.Unknown)) })
    )
  )
);
const privateHost = /^[a-z0-9-]+$/u;

const assertTailnet = ({ kind, metadata, spec }: Resource) => {
  const annotations = metadata.annotations ?? {};
  const tags = annotations["tailscale.com/tags"] ?? "";
  assert.notProperty(annotations, "tailscale.com/funnel");
  if (metadata.namespace === "photos" && kind === "Ingress") {
    assert.equal(metadata.name, "photos");
    assert.deepEqual(annotations, { "tailscale.com/tags": "tag:photos" });
    assert.deepEqual(spec, photosIngress);
  } else if (metadata.namespace === "photos" && kind === "Service") {
    assert.deepEqual(annotations, {});
    assert.isDefined(spec);
    assert.equal(spec.type, "ClusterIP");
    assert.deepEqual(spec.externalIPs ?? [], []);
    assert.isUndefined(spec.loadBalancerClass ?? undefined);
    assert.isTrue(
      (optionalPorts(spec.ports) ?? []).every(
        ({ nodePort }) => (nodePort ?? undefined) === undefined
      )
    );
  } else if (kind === "Ingress" && spec?.ingressClassName === "tailscale") {
    const hosts = (tlsHosts(spec.tls) ?? []).flatMap(
      ({ hosts: values }) => values ?? []
    );
    assert.equal(tags, "tag:k8s-operator");
    assert.isTrue(
      hosts.some((host) => typeof host === "string" && privateHost.test(host))
    );
    assert.notInclude(hosts, "photos");
  } else if (
    kind === "Service" &&
    (spec?.loadBalancerClass === "tailscale" ||
      annotations["tailscale.com/expose"] === "true")
  ) {
    assert.equal(tags, "tag:k8s-operator");
    const host = annotations["tailscale.com/hostname"];
    assert.isDefined(host);
    assert.match(host, privateHost);
    assert.notEqual(host, "photos");
  } else {
    assert.equal(tags, "");
  }
};

it.live(
  "keeps the private Tailnet route and its backend grant in separate stages",
  () =>
    Effect.gen(function* checkTailnetStages() {
      const [base, route, access] = yield* Effect.all(
        [
          render("deploy/photos/base"),
          readManifest("deploy/photos/tailnet.yaml"),
          readManifest("deploy/photos/proxy-access.yaml"),
        ],
        { concurrency: "unbounded" }
      );
      assert.deepEqual(
        route.map(({ kind }) => kind),
        ["Ingress"]
      );
      assert.deepEqual(
        access.map(({ kind }) => kind),
        ["NetworkPolicy"]
      );
      const all = [...base, ...route, ...access];
      for (const resource of all) {
        assertTailnet(resource);
      }
      const ingress = exactlyOne(all.filter(({ kind }) => kind === "Ingress"));
      assert.deepEqual(
        [ingress.metadata.namespace, ingress.metadata.name],
        ["photos", "photos"]
      );
      const policies = all.filter(({ kind }) => kind === "NetworkPolicy");
      assert.lengthOf(policies, 10);
      const proxy = exactlyOne(
        policies.filter(
          ({ metadata }) => metadata.name === "photos-proxy-to-server"
        )
      );
      assert.equal(proxy.metadata.namespace, "photos");
      assert.deepEqual(proxy.spec, {
        podSelector: { matchLabels: { app: "immich-server" } },
        policyTypes: ["Ingress"],
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
                },
                podSelector: {
                  matchLabels: {
                    "tailscale.com/parent-resource": "photos",
                    "tailscale.com/parent-resource-ns": "photos",
                    "tailscale.com/parent-resource-type": "ingress",
                  },
                },
              },
            ],
            ports: [{ protocol: "TCP", port: 2283 }],
          },
        ],
      });
    }).pipe(Effect.provide(fixtureLayer))
);

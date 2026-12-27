// Which nodes back each Ingress, so the page can fold a route into a machine's
// incident without opening the services watch.
import type { Exposure } from "@homelab/api/overview";
import { Schema } from "effect";

import { Metadata, optional, Strings, Text } from "./overview-kube.ts";

const Backend = Schema.Struct({
  service: optional(Schema.Struct({ name: Text })),
});

export const Ingresses = Schema.Array(
  Schema.Struct({
    metadata: Metadata,
    spec: optional(
      Schema.Struct({
        defaultBackend: optional(Backend),
        rules: optional(
          Schema.Array(
            Schema.Struct({
              http: optional(
                Schema.Struct({
                  paths: Schema.Array(Schema.Struct({ backend: Backend })),
                })
              ),
            })
          )
        ),
      })
    ),
  })
);

export const Services = Schema.Array(
  Schema.Struct({
    metadata: Metadata,
    spec: optional(Schema.Struct({ selector: optional(Strings) })),
  })
);

export const PlacedPods = Schema.Array(
  Schema.Struct({
    metadata: Schema.Struct({
      labels: optional(Strings),
      namespace: optional(Text),
    }),
    spec: Schema.Struct({ nodeName: optional(Text) }),
  })
);

export const exposureFrom = (
  ingresses: typeof Ingresses.Type | null,
  services: typeof Services.Type | null,
  pods: typeof PlacedPods.Type | null
): Exposure | null => {
  if (!(ingresses && services && pods)) {
    return null;
  }
  const exposed = ingresses.map(({ metadata, spec }) => ({
    ingress: { name: metadata.name, namespace: metadata.namespace ?? "" },
    ...(metadata.annotations?.["tailscale.com/proxy-group"]
      ? { proxyGroup: metadata.annotations["tailscale.com/proxy-group"] }
      : {}),
    routes: [
      spec?.defaultBackend,
      ...(spec?.rules ?? []).flatMap(
        (rule) => rule.http?.paths.map((path) => path.backend) ?? []
      ),
    ].flatMap((backend) =>
      backend?.service ? [{ service: backend.service.name }] : []
    ),
  }));
  const used = new Set(
    exposed.flatMap(({ ingress, routes }) =>
      routes.map((route) => `${ingress.namespace}/${route.service}`)
    )
  );
  return {
    ingresses: exposed,
    services: services
      .filter(({ metadata }) =>
        used.has(`${metadata.namespace}/${metadata.name}`)
      )
      .map(({ metadata, spec }) => {
        const selector = Object.entries(spec?.selector ?? {});
        const backing = selector.length
          ? pods.filter(
              (pod) =>
                pod.metadata.namespace === metadata.namespace &&
                selector.every(
                  ([key, value]) => pod.metadata.labels?.[key] === value
                )
            )
          : [];
        return {
          pods: backing.map((pod) => ({
            nodeName: pod.spec.nodeName ?? null,
          })),
          service: {
            name: metadata.name,
            namespace: metadata.namespace ?? "",
          },
        };
      }),
  };
};

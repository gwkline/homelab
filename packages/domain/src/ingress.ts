import { Schema } from "effect";

// Every UI here is exposed by a Tailscale Ingress, so the class is a closed
// set rather than a free string: Console cannot build a tailnet URL for a
// host some other controller answers. An Ingress of another class is not
// this aggregate and the boundary rejects it.
export const IngressClass = Schema.Literals(["tailscale"]);
export type IngressClass = typeof IngressClass.Type;

// The API permits a Service port by number or by name. Our manifests use
// numbers, but the projection records which the object gave instead of
// guessing when a named-port Ingress appears.
const BackendPortJson = Schema.Union([
  Schema.Struct({ number: Schema.Finite }),
  Schema.Struct({ name: Schema.String }),
]);

const BackendJson = Schema.Struct({
  service: Schema.Struct({
    name: Schema.String,
    port: Schema.optional(BackendPortJson),
  }),
});

// A path rule's backend is the same shape as a default backend; pathType
// is the API's closed set and the UI branches on it.
const RuleJson = Schema.Struct({
  host: Schema.optional(Schema.String),
  http: Schema.Struct({
    paths: Schema.Array(
      Schema.Struct({
        backend: BackendJson,
        path: Schema.optional(Schema.String),
        pathType: Schema.Literals([
          "Exact",
          "Prefix",
          "ImplementationSpecific",
        ]),
      })
    ),
  }),
});

// The API's Ingress, reduced to what the console reads. The k8s boundary
// decodes JSON into this and the pure projection below turns it into what
// the pages work from; the samples in the test are this shape.
export const IngressJson = Schema.Struct({
  metadata: Schema.Struct({
    annotations: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
  }),
  spec: Schema.Struct({
    defaultBackend: Schema.optional(BackendJson),
    ingressClassName: IngressClass,
    rules: Schema.optional(Schema.Array(RuleJson)),
    tls: Schema.optional(
      Schema.Array(
        Schema.Struct({ hosts: Schema.optional(Schema.Array(Schema.String)) })
      )
    ),
  }),
  // Absent until the operator has provisioned the proxy, so the projection
  // carries a null hostname rather than inventing one.
  status: Schema.optional(
    Schema.Struct({
      loadBalancer: Schema.optional(
        Schema.Struct({
          ingress: Schema.optional(
            Schema.Array(
              Schema.Struct({
                hostname: Schema.optional(Schema.String),
                ip: Schema.optional(Schema.String),
              })
            )
          ),
        })
      ),
    })
  ),
});
export type IngressJson = typeof IngressJson.Type;

// A Service a route forwards to. The API names the port one way, so exactly
// one of the two fields is set; both null means the object named neither.
export const IngressBackend = Schema.Struct({
  host: Schema.NullOr(Schema.String),
  path: Schema.NullOr(Schema.String),
  pathType: Schema.NullOr(
    Schema.Literals(["Exact", "Prefix", "ImplementationSpecific"])
  ),
  portName: Schema.NullOr(Schema.String),
  portNumber: Schema.NullOr(Schema.Finite),
  service: Schema.String,
});
export type IngressBackend = typeof IngressBackend.Type;

// An Ingress as the pages present it: the tailnet identity the operator
// assigned, the tags it carries, and the Services it fronts. `hostname` is
// the fully qualified status name; `hosts` are the MagicDNS labels from
// spec.tls, which the UI joins with the tailnet suffix when status is not
// there yet.
export const Ingress = Schema.Struct({
  backends: Schema.Array(IngressBackend),
  created: Schema.String,
  hostname: Schema.NullOr(Schema.String),
  hosts: Schema.Array(Schema.String),
  ingressClass: IngressClass,
  name: Schema.String,
  namespace: Schema.String,
  tags: Schema.Array(Schema.String),
});
export type Ingress = typeof Ingress.Type;

const TAGS_ANNOTATION = "tailscale.com/tags";

// The annotation is a comma-separated list; the UI wants tags, not a string
// whose grammar it must remember. Empty entries are not tags.
const splitTags = (raw: string | undefined): readonly string[] => {
  const tags: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const tag = part.trim();
    if (tag !== "") {
      tags.push(tag);
    }
  }
  return tags;
};

const backendFromJson = (
  backend: typeof BackendJson.Type,
  route: {
    readonly host?: string;
    readonly path?: string;
    readonly pathType?: "Exact" | "Prefix" | "ImplementationSpecific";
  } = {}
): IngressBackend => {
  const { port } = backend.service;
  return {
    host: route.host ?? null,
    path: route.path ?? null,
    pathType: route.pathType ?? null,
    portName: port !== undefined && "name" in port ? port.name : null,
    portNumber: port !== undefined && "number" in port ? port.number : null,
    service: backend.service.name,
  };
};

// Preserve the fallback backend alongside each rule path so the projection
// can show every declared route without collapsing distinct hosts or paths.
const backendsFromJson = (json: IngressJson): readonly IngressBackend[] => {
  const backends: IngressBackend[] = [];
  if (json.spec.defaultBackend !== undefined) {
    backends.push(backendFromJson(json.spec.defaultBackend));
  }
  for (const rule of json.spec.rules ?? []) {
    for (const path of rule.http.paths) {
      backends.push(
        backendFromJson(path.backend, {
          ...(rule.host === undefined ? {} : { host: rule.host }),
          ...(path.path === undefined ? {} : { path: path.path }),
          pathType: path.pathType,
        })
      );
    }
  }
  return backends;
};

// spec.tls carries the tailnet labels; a rule host is the fallback for an
// Ingress that routes without TLS configured.
const hostsFromJson = (json: IngressJson): readonly string[] => {
  const tlsHosts = json.spec.tls?.flatMap((tls) => tls.hosts ?? []) ?? [];
  if (tlsHosts.length > 0) {
    return tlsHosts;
  }
  const ruleHosts = (json.spec.rules ?? []).flatMap((rule) =>
    rule.host === undefined ? [] : [rule.host]
  );
  return ruleHosts;
};

export const ingressFromJson = (json: IngressJson): Ingress => ({
  backends: backendsFromJson(json),
  created: json.metadata.creationTimestamp,
  hostname: json.status?.loadBalancer?.ingress?.[0]?.hostname ?? null,
  hosts: hostsFromJson(json),
  ingressClass: json.spec.ingressClassName,
  name: json.metadata.name,
  namespace: json.metadata.namespace,
  tags: splitTags(json.metadata.annotations?.[TAGS_ANNOTATION]),
});

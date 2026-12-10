// The Service kind in one file: the core/v1 object as the API sends it, the
// decode into the domain projection, and the spec the registry serves through
// the generic list-and-watch. A kind never opens a connection.
import type { Service, ServicePort } from "@homelab/domain/service";
import {
  Service as ServiceSchema,
  ServiceIpFamily,
  ServiceIpFamilyPolicy,
  ServiceLoadBalancerIpMode,
  ServiceProtocol,
  ServiceSessionAffinity,
  ServiceTrafficPolicy,
  ServiceType,
} from "@homelab/domain/service";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// A port is an int32 the API validates into 1..65535; zero, a negative or a
// fraction is an object the API could not have written, so it is an issue
// rather than a number the page would draw.
const PortNumber = Schema.Int.check(Schema.isGreaterThan(0));

// targetPort is the API's own int-or-name union: the number a pod listens on,
// or the name of a container port. Neither is coerced into the other.
const TargetPortJson = Schema.Union([PortNumber, Schema.String]);

const ServicePortJson = Schema.Struct({
  name: Schema.optional(Schema.String),
  nodePort: Schema.optional(PortNumber),
  port: PortNumber,
  protocol: Schema.optional(ServiceProtocol),
  targetPort: Schema.optional(TargetPortJson),
});

const LoadBalancerIngressJson = Schema.Struct({
  hostname: Schema.optional(Schema.String),
  ip: Schema.optional(Schema.String),
  ipMode: Schema.optional(ServiceLoadBalancerIpMode),
});

// A Service as the API sends it, reduced to what the domain reads. Every
// field the API defaults or omits stays optional here and is normalized in
// the projection below; metadata, spec and the ports' port numbers are always
// present on a real object, so a stripped one is malformed rather than a
// service with no name or listening port.
const ServiceJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
  }),
  spec: Schema.Struct({
    clusterIP: Schema.optional(Schema.String),
    clusterIPs: Schema.optional(Schema.Array(Schema.String)),
    externalIPs: Schema.optional(Schema.Array(Schema.String)),
    externalName: Schema.optional(Schema.String),
    externalTrafficPolicy: Schema.optional(ServiceTrafficPolicy),
    internalTrafficPolicy: Schema.optional(ServiceTrafficPolicy),
    ipFamilies: Schema.optional(Schema.Array(ServiceIpFamily)),
    ipFamilyPolicy: Schema.optional(ServiceIpFamilyPolicy),
    ports: Schema.optional(Schema.Array(ServicePortJson)),
    selector: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    sessionAffinity: Schema.optional(ServiceSessionAffinity),
    type: Schema.optional(ServiceType),
  }),
  status: Schema.optional(
    Schema.Struct({
      loadBalancer: Schema.optional(
        Schema.Struct({
          ingress: Schema.optional(Schema.Array(LoadBalancerIngressJson)),
        })
      ),
    })
  ),
});

type ApiService = typeof ServiceJson.Type;
type ApiServicePort = typeof ServicePortJson.Type;

// The API's empty string and its absence both mean "this service has no such
// address"; an ExternalName service is the reason clusterIP can be neither an
// IP nor the headless literal "None".
const addressOf = (value: string | undefined): string | null =>
  value === undefined || value === "" ? null : value;

const portOf = (port: ApiServicePort): ServicePort => ({
  name: port.name ?? null,
  nodePort: port.nodePort ?? null,
  port: port.port,
  // The API defaults a missing protocol to TCP and a missing targetPort to
  // the service port itself; writing those defaults is what the server would
  // have stored, not an invented reading.
  protocol: port.protocol ?? "TCP",
  targetPort: port.targetPort ?? port.port,
});

// The pure projection from the decoded API object to the domain aggregate.
// Absences become the empty reading (no external IPs, no balancer, no
// policy), and the API's own defaults are applied where it would have
// defaulted them.
const serviceFromJson = (json: ApiService): Service => {
  const clusterIp = addressOf(json.spec.clusterIP);
  return {
    clusterIp,
    // Older objects carry only clusterIP; newer ones list every family's
    // address. Falling back to the single address keeps the field honest for
    // both, and an ExternalName service genuinely has none.
    clusterIps: json.spec.clusterIPs ?? (clusterIp === null ? [] : [clusterIp]),
    created: json.metadata.creationTimestamp,
    externalIps: json.spec.externalIPs ?? [],
    externalName: json.spec.externalName ?? null,
    externalTrafficPolicy: json.spec.externalTrafficPolicy ?? null,
    internalTrafficPolicy: json.spec.internalTrafficPolicy ?? null,
    ipFamilies: json.spec.ipFamilies ?? [],
    ipFamilyPolicy: json.spec.ipFamilyPolicy ?? null,
    loadBalancer: (json.status?.loadBalancer?.ingress ?? []).map((ingress) => ({
      hostname: ingress.hostname ?? null,
      ip: ingress.ip ?? null,
      ipMode: ingress.ipMode ?? null,
    })),
    name: json.metadata.name,
    namespace: json.metadata.namespace,
    ports: (json.spec.ports ?? []).map(portOf),
    selector: json.spec.selector ?? {},
    sessionAffinity: json.spec.sessionAffinity ?? "None",
    type: json.spec.type ?? "ClusterIP",
  };
};

// The boundary decode: the API contract first, then the domain schema, so an
// impossible reading becomes a typed failure instead of a value the UI would
// have to distrust.
export const decodeService = (
  json: unknown
): Effect.Effect<Service, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(ServiceJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "a service object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(ServiceSchema)(serviceFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a service object carried a reading the domain cannot represent"
          )
        )
      )
  );

export const serviceSpec: KindSpec<Service> = {
  decode: decodeService,
  name: "services",
  path: "/api/v1/services",
};

registerKind(serviceSpec);

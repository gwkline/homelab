import { Schema } from "effect";

// How a Service is exposed. The API's own closed set: a page switches on
// this to choose what to show (an external name, a load-balancer address).
export const ServiceType = Schema.Literals([
  "ClusterIP",
  "NodePort",
  "LoadBalancer",
  "ExternalName",
]);
export type ServiceType = typeof ServiceType.Type;

// The transport a port speaks. SCTP is rare but legal, so leaving it out
// would turn a real service into a decode failure.
export const ServiceProtocol = Schema.Literals(["TCP", "UDP", "SCTP"]);
export type ServiceProtocol = typeof ServiceProtocol.Type;

// Sticky routing as the API records it; "None" is the API's ordinary value.
export const ServiceSessionAffinity = Schema.Literals(["None", "ClientIP"]);
export type ServiceSessionAffinity = typeof ServiceSessionAffinity.Type;

// Which address families a service publishes. Kept apart from the policy
// below because a service can prefer dual-stack without requiring it.
export const ServiceIpFamily = Schema.Literals(["IPv4", "IPv6"]);
export type ServiceIpFamily = typeof ServiceIpFamily.Type;

export const ServiceIpFamilyPolicy = Schema.Literals([
  "SingleStack",
  "PreferDualStack",
  "RequireDualStack",
]);
export type ServiceIpFamilyPolicy = typeof ServiceIpFamilyPolicy.Type;

// Where a connection may be routed: any node in the cluster, or only a
// node that runs a backing pod.
export const ServiceTrafficPolicy = Schema.Literals(["Cluster", "Local"]);
export type ServiceTrafficPolicy = typeof ServiceTrafficPolicy.Type;

// Whether a load-balancer address is the client's direct destination or a
// proxy that forwards to it.
export const ServiceLoadBalancerIpMode = Schema.Literals(["VIP", "Proxy"]);
export type ServiceLoadBalancerIpMode = typeof ServiceLoadBalancerIpMode.Type;

// One declared port. targetPort is the API's own int-or-name union, so it
// stays a union here rather than being coerced to one shape.
export const ServicePort = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  nodePort: Schema.NullOr(Schema.Finite),
  port: Schema.Finite,
  protocol: ServiceProtocol,
  targetPort: Schema.Union([Schema.Finite, Schema.String]),
});
export type ServicePort = typeof ServicePort.Type;

// One address a load balancer assigned. A service can report an IP, a
// hostname, or both; ipMode says how traffic reaches it.
export const ServiceLoadBalancerIngress = Schema.Struct({
  hostname: Schema.NullOr(Schema.String),
  ip: Schema.NullOr(Schema.String),
  ipMode: Schema.NullOr(ServiceLoadBalancerIpMode),
});
export type ServiceLoadBalancerIngress = typeof ServiceLoadBalancerIngress.Type;

// A service as the panel presents it: the projection of a Kubernetes
// Service the list and detail views work from. The k8s boundary decodes
// into this and defaults anything the API omitted.
export const Service = Schema.Struct({
  // Headless services report the literal "None", and ExternalName services
  // have no address at all, so the IP is absent rather than invented.
  clusterIp: Schema.NullOr(Schema.String),
  clusterIps: Schema.Array(Schema.String),
  created: Schema.String,
  externalIps: Schema.Array(Schema.String),
  externalName: Schema.NullOr(Schema.String),
  // Only NodePort and LoadBalancer services carry an external policy.
  externalTrafficPolicy: Schema.NullOr(ServiceTrafficPolicy),
  internalTrafficPolicy: Schema.NullOr(ServiceTrafficPolicy),
  ipFamilies: Schema.Array(ServiceIpFamily),
  ipFamilyPolicy: Schema.NullOr(ServiceIpFamilyPolicy),
  loadBalancer: Schema.Array(ServiceLoadBalancerIngress),
  name: Schema.String,
  namespace: Schema.String,
  ports: Schema.Array(ServicePort),
  // Empty for a service with no selector (ExternalName): "selects nothing"
  // is the truth the page shows, not a missing reading.
  selector: Schema.Record(Schema.String, Schema.String),
  sessionAffinity: ServiceSessionAffinity,
  type: ServiceType,
});
export type Service = typeof Service.Type;

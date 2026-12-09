import { Schema } from "effect";

// The two directions a NetworkPolicy can control. Policies are additive, so
// one object may govern either or both; the console shows each rule under
// its declared direction instead of inferring one from the lists present.
export const NetworkPolicyType = Schema.Literals(["Ingress", "Egress"]);
export type NetworkPolicyType = typeof NetworkPolicyType.Type;

// The operator a selector requirement applies. The API's closed set: In and
// NotIn compare against values, Exists and DoesNotExist only test the key.
export const LabelSelectorOperator = Schema.Literals([
  "In",
  "NotIn",
  "Exists",
  "DoesNotExist",
]);
export type LabelSelectorOperator = typeof LabelSelectorOperator.Type;

// The transport a policy port names, the same closed set Service uses. SCTP
// is rare but legal, so leaving it out would turn a real policy into a decode
// failure.
export const NetworkPolicyProtocol = Schema.Literals(["TCP", "UDP", "SCTP"]);
export type NetworkPolicyProtocol = typeof NetworkPolicyProtocol.Type;

// A port is a number in the transport's range or the name of a container
// port, so it stays a union rather than being coerced to one shape. A number
// outside 1-65535 is impossible, so it is an issue instead of being clamped
// into range.
const PortNumber = Schema.Int.check(
  Schema.isBetween({ maximum: 65_535, minimum: 1 })
);
const Port = Schema.Union([PortNumber, Schema.String]);

// One port a rule opens. endPort turns the single port into an inclusive
// range; the API only allows it beside a numeric port.
export const NetworkPolicyPort = Schema.Struct({
  endPort: Schema.optionalKey(PortNumber),
  port: Schema.optionalKey(Port),
  protocol: NetworkPolicyProtocol,
});
export type NetworkPolicyPort = typeof NetworkPolicyPort.Type;

// One requirement in a selector. values is absent for Exists and
// DoesNotExist, where there is no value to compare the key against.
export const LabelSelectorRequirement = Schema.Struct({
  key: Schema.String,
  operator: LabelSelectorOperator,
  values: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type LabelSelectorRequirement = typeof LabelSelectorRequirement.Type;

// A label selector as the API sends it. Both fields are omitted for an empty
// selector, and an empty selector matches every pod in the namespace, so the
// absence is meaningful and kept rather than defaulted.
export const LabelSelector = Schema.Struct({
  matchExpressions: Schema.optionalKey(Schema.Array(LabelSelectorRequirement)),
  matchLabels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type LabelSelector = typeof LabelSelector.Type;

// A CIDR a rule admits or denies, with the ranges carved out of it. The
// strings are the API's own; re-validating CIDR text would duplicate the
// apiserver and reject nothing it accepts.
export const IpBlock = Schema.Struct({
  cidr: Schema.String,
  except: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type IpBlock = typeof IpBlock.Type;

// One source (ingress) or destination (egress) of a rule. A well-formed peer
// sets exactly one of pods here, pods in another namespace, or a CIDR; the
// other two are absent, so all three stay optional rather than null.
export const NetworkPolicyPeer = Schema.Struct({
  ipBlock: Schema.optionalKey(IpBlock),
  namespaceSelector: Schema.optionalKey(LabelSelector),
  podSelector: Schema.optionalKey(LabelSelector),
});
export type NetworkPolicyPeer = typeof NetworkPolicyPeer.Type;

// A rule admits traffic from the listed peers on the listed ports. An absent
// from admits every source and an absent ports opens every port; both are the
// API's meaning, so they stay absent instead of becoming empty lists.
export const NetworkPolicyIngressRule = Schema.Struct({
  from: Schema.optionalKey(Schema.Array(NetworkPolicyPeer)),
  ports: Schema.optionalKey(Schema.Array(NetworkPolicyPort)),
});
export type NetworkPolicyIngressRule = typeof NetworkPolicyIngressRule.Type;

// The egress mirror of an ingress rule: to names destinations, and an absent
// to admits every destination.
export const NetworkPolicyEgressRule = Schema.Struct({
  ports: Schema.optionalKey(Schema.Array(NetworkPolicyPort)),
  to: Schema.optionalKey(Schema.Array(NetworkPolicyPeer)),
});
export type NetworkPolicyEgressRule = typeof NetworkPolicyEgressRule.Type;

// The API's NetworkPolicy, reduced to what the console reads. The k8s
// boundary decodes JSON into this; the projection below flattens metadata
// and turns an omitted rule list into "no rules of that direction".
export const NetworkPolicyJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
  }),
  spec: Schema.Struct({
    egress: Schema.optionalKey(Schema.Array(NetworkPolicyEgressRule)),
    ingress: Schema.optionalKey(Schema.Array(NetworkPolicyIngressRule)),
    podSelector: LabelSelector,
    policyTypes: Schema.Array(NetworkPolicyType),
  }),
});
export type NetworkPolicyJson = typeof NetworkPolicyJson.Type;

// A NetworkPolicy as the pages present it: the pods it selects, the
// directions it constrains, and the rules it carries. The k8s boundary
// decodes into this and the UI branches on the closed literals above.
export const NetworkPolicy = Schema.Struct({
  // ISO 8601, as the API returns it.
  created: Schema.String,
  egress: Schema.Array(NetworkPolicyEgressRule),
  ingress: Schema.Array(NetworkPolicyIngressRule),
  name: Schema.String,
  namespace: Schema.String,
  podSelector: LabelSelector,
  policyTypes: Schema.Array(NetworkPolicyType),
});
export type NetworkPolicy = typeof NetworkPolicy.Type;

export const networkPolicyFromJson = (
  json: NetworkPolicyJson
): NetworkPolicy => ({
  created: json.metadata.creationTimestamp,
  egress: json.spec.egress ?? [],
  ingress: json.spec.ingress ?? [],
  name: json.metadata.name,
  namespace: json.metadata.namespace,
  podSelector: json.spec.podSelector,
  policyTypes: json.spec.policyTypes,
});

import { Ingress, IngressBackend } from "@homelab/domain/ingress";
import { PodSummary } from "@homelab/domain/pod";
import { Service } from "@homelab/domain/service";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { WatchStatus } from "./live.ts";

// One Service with the pods its selector matches. The list is the join
// the fold performed against the pod watch, never a lookup at read time:
// a selector that matches nothing is an empty list, because "this
// service has no endpoints" is a fact the cluster reported, not a
// missing reading to guess at.
export const ServiceWithPods = Schema.Struct({
  pods: Schema.Array(PodSummary),
  service: Service,
});
export type ServiceWithPods = typeof ServiceWithPods.Type;

// One Ingress with the routes it declares. The routes are the ingress's
// own backends lifted out so a page can render the front door and its
// targets without re-walking the rule tree; the ingress carries the same
// declarations, so the two can never disagree.
export const IngressWithRoutes = Schema.Struct({
  ingress: Ingress,
  routes: Schema.Array(IngressBackend),
});
export type IngressWithRoutes = typeof IngressWithRoutes.Type;

// Every stream element is the whole state: the services with their
// backing pods, the ingresses with their routes, why the data is the way
// it is (live, reconnecting, permission-denied) and how old it is. The
// three Kubernetes watches are folded once on the server; a client only
// replaces what it had.
export const ServicesWatch = Schema.Struct({
  ingresses: Schema.Array(IngressWithRoutes),
  ingressesStatus: WatchStatus,
  lastUpdatedAt: Schema.NullOr(Schema.String),
  podsStatus: WatchStatus,
  services: Schema.Array(ServiceWithPods),
  servicesStatus: WatchStatus,
  since: Schema.NullOr(Schema.String),
  status: WatchStatus,
});
export type ServicesWatch = typeof ServicesWatch.Type;

// The services and ingresses RPC surface, one group shared by server and
// client. The element is whole state, so a slow client misses nothing it
// cannot recover from the next envelope.
export const ServicesRpcs = RpcGroup.make(
  Rpc.make("WatchServices", {
    stream: true,
    success: ServicesWatch,
  })
);

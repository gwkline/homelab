import { Effect, Result, Schema } from "effect";

import { condition, DrillPod, list, Node } from "./census.ts";
import { DesktopHttps, probes } from "./desktop-https.ts";

const agent = "agent-1";
const desktop = "gkline-desktop";
const {
  Array: array,
  optionalKey: optional,
  String: string,
  Struct: struct,
} = Schema;
const Labels = optional(Schema.Record(string, string));
const Ingress = struct({
  metadata: struct({ annotations: Labels, name: string }),
  spec: struct({
    defaultBackend: optional(
      struct({ service: optional(struct({ name: string })) })
    ),
    ingressClassName: optional(string),
  }),
  status: optional(
    struct({
      loadBalancer: optional(
        struct({
          ingress: optional(array(struct({ hostname: optional(string) }))),
        })
      ),
    })
  ),
});
const Slice = struct({
  endpoints: array(
    struct({
      conditions: optional(
        struct({
          ready: optional(Schema.Boolean),
          terminating: optional(Schema.Boolean),
        })
      ),
      nodeName: optional(string),
    })
  ),
  metadata: struct({ labels: Labels }),
});

const coreRoute = (
  namespace: string,
  ingress: string,
  service: string,
  probe: keyof typeof probes
) => ({ ingress, namespace, probe, service });
const routes = {
  console: coreRoute("agents", "console", "console-http", "console"),
  "email-classifier": coreRoute(
    "email-agent",
    "email-classifier",
    "email-classifier",
    "email-classifier"
  ),
  executor: coreRoute("agents", "executor", "executor", "executor"),
  knowledge: coreRoute(
    "agents",
    "knowledge",
    "knowledge-retrieval-http",
    "knowledge"
  ),
  t3code: coreRoute("agents", "t3code-0", "t3code-0", "t3"),
  "work-t3code": coreRoute("work", "work-t3code-0", "work-t3code-0", "t3"),
};
export type CoreRoute = keyof typeof routes;
export const isCoreRoute = (value: string): value is CoreRoute =>
  Object.hasOwn(routes, value);
const allRoutes = Object.keys(routes).filter(isCoreRoute);

const nodeHealth = (node: typeof Node.Type | undefined) => {
  if (!node) {
    return "absent";
  }
  if (condition(node, "Ready", "True")) {
    return "ready";
  }
  if (
    condition(node, "Ready", "False") ||
    condition(node, "Ready", "Unknown")
  ) {
    return "not-ready";
  }
  return "unknown";
};

const serviceLabel = "kubernetes.io/service-name";

const routeCensus = Effect.fnUntraced(function* routeCensus(
  kubeconfig: string,
  key: CoreRoute
) {
  const { namespace, ingress, service, probe } = routes[key];
  const [ingresses, slices] = yield* Effect.all(
    [
      list(
        kubeconfig,
        Ingress,
        "ingresses",
        "-n",
        namespace,
        "--field-selector",
        `metadata.name=${ingress}`
      ),
      list(
        kubeconfig,
        Slice,
        "endpointslices",
        "-n",
        namespace,
        "-l",
        `${serviceLabel}=${service}`
      ),
    ],
    { concurrency: 2 }
  );
  return {
    endpoints: slices
      .filter(({ metadata }) => metadata.labels?.[serviceLabel] === service)
      .flatMap((slice) => slice.endpoints),
    ingress,
    key,
    namespace,
    object: ingresses.find(({ metadata }) => metadata.name === ingress),
    probe,
    service,
  };
});

const routeHost = ({
  object,
  ingress,
  service,
}: Effect.Success<ReturnType<typeof routeCensus>>) => {
  if (!object) {
    return { state: "missing-ingress" } as const;
  }
  const annotations = object.metadata.annotations ?? {};
  if (
    object.spec.ingressClassName !== "tailscale" ||
    object.spec.defaultBackend?.service?.name !== service ||
    annotations["tailscale.com/proxy-class"] !== "homelab-core-standalone" ||
    Object.hasOwn(annotations, "tailscale.com/proxy-group")
  ) {
    return { state: "unexpected-ingress" } as const;
  }
  const host = object.status?.loadBalancer?.ingress?.[0]?.hostname;
  return host?.startsWith(`${ingress}.`) &&
    /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/u.test(host)
    ? ({ host, state: "assigned" } as const)
    : ({ state: "no-hostname" } as const);
};

const proxyNode = (node: string | undefined) => {
  if (node === desktop) {
    return "desktop";
  }
  if (node === agent) {
    return agent;
  }
  return node ? "other" : "unscheduled";
};

const proxyState = (pod: typeof DrillPod.Type, desktopOffline: boolean) => {
  if (pod.metadata.deletionTimestamp) {
    return "terminating";
  }
  if (pod.spec.nodeName === desktop && desktopOffline) {
    return "offline";
  }
  return condition(pod, "Ready", "True") ? "ready" : "not-ready";
};

const proxyPlacement = (
  pods: readonly (typeof DrillPod.Type)[],
  route: { readonly ingress: string; readonly namespace: string },
  desktopOffline: boolean
) =>
  pods
    .filter(({ metadata }) => {
      const { labels } = metadata;
      return (
        labels?.["tailscale.com/parent-resource"] === route.ingress &&
        labels["tailscale.com/parent-resource-ns"] === route.namespace &&
        labels["tailscale.com/parent-resource-type"] === "ingress"
      );
    })
    .map((pod) => ({
      placement: proxyNode(pod.spec.nodeName),
      state: proxyState(pod, desktopOffline),
    }));

export const desktopOff = Effect.fnUntraced(
  function* desktopOff(kubeconfig: string, selection: readonly CoreRoute[]) {
    const http = yield* DesktopHttps;
    const { nodes, pods, readings } = yield* Effect.all(
      {
        nodes: list(kubeconfig, Node, "nodes"),
        pods: list(
          kubeconfig,
          DrillPod,
          "pods",
          "-n",
          "tailscale",
          "-l",
          "tailscale.com/parent-resource-type=ingress"
        ),
        readings: Effect.forEach(
          selection.length ? selection : allRoutes,
          (route) => routeCensus(kubeconfig, route),
          { concurrency: 3 }
        ),
      },
      { concurrency: "unbounded" }
    );
    const readyNodes = new Set(
      nodes
        .filter((node) => nodeHealth(node) === "ready")
        .map((node) => node.metadata.name)
    );
    const agentHealth = nodeHealth(
      nodes.find((node) => node.metadata.name === agent)
    );
    const desktopHealth = nodeHealth(
      nodes.find((node) => node.metadata.name === desktop)
    );
    const desktopOffline =
      desktopHealth === "absent" || desktopHealth === "not-ready";
    const reports = yield* Effect.forEach(
      readings,
      (reading) =>
        Effect.gen(function* routeReport() {
          const proxies = proxyPlacement(pods, reading, desktopOffline);
          const readyEndpoints = reading.endpoints.filter(
            ({ conditions }) =>
              conditions?.ready === true && !conditions.terminating
          );
          const readyOffDesktop = readyEndpoints.filter(
            ({ nodeName }) =>
              nodeName && nodeName !== desktop && readyNodes.has(nodeName)
          ).length;
          const host = routeHost(reading);
          const https =
            host.state === "assigned"
              ? yield* http.check(host.host, probes[reading.probe])
              : host;
          return {
            healthy:
              proxies.some(
                ({ placement, state }) =>
                  placement === "agent-1" && state === "ready"
              ) &&
              readyOffDesktop > 0 &&
              https.state === "healthy",
            https,
            proxies,
            readyEndpoints: readyEndpoints.length,
            readyOffDesktop,
            route: reading.key,
          };
        }),
      { concurrency: 3 }
    );
    return {
      nodes: { agent1: agentHealth, desktop: desktopHealth },
      routes: reports,
      status:
        agentHealth === "ready" &&
        desktopOffline &&
        reports.every(({ healthy }) => healthy)
          ? "healthy"
          : "not-verified",
    } as const;
  },
  Effect.result,
  Effect.map((result) => {
    if (Result.isSuccess(result)) {
      return result.success;
    }
    const error = result.failure;
    return {
      message: error.message,
      status:
        error._tag === "DrillError" && error.kind === "api-unreachable"
          ? "api-unreachable"
          : "api-error",
    } as const;
  })
);

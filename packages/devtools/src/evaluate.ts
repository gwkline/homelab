import type {
  DevTool,
  DevToolHealth,
  DevToolProbe,
  DevToolState,
} from "@homelab/domain/devtool";
import { Effect, Result } from "effect";

import type { DevToolsError } from "./errors.ts";
import type {
  DevToolsSource,
  PodView,
  ProbeResult,
  ServiceView,
} from "./source.ts";

// Substitute the {tailnet} placeholder; null while the suffix is unknown, so
// the card says "unconfigured" instead of linking to a domain that is not
// this cluster's.
const resolveToolUrl = (
  template: string,
  tailnet: string | null
): string | null => {
  if (!template.includes("{tailnet}")) {
    return template;
  }
  if (tailnet === null) {
    return null;
  }
  return template.replace("{tailnet}", tailnet);
};

const serviceKey = (probe: DevToolProbe): string =>
  `${probe.namespace}/${probe.service}`;

// Returns the failure detail, or null when the Service's pods are ready.
// An empty selector selects nothing to check, so it is not an outage.
const readinessDetail = (
  probe: DevToolProbe,
  service: ServiceView,
  pods: Effect.Effect<readonly PodView[], DevToolsError>
): Effect.Effect<string | null, DevToolsError> =>
  Effect.gen(function* () {
    const selector = Object.entries(service.selector);
    if (selector.length === 0) {
      return null;
    }
    const all = yield* pods;
    const matching = all.filter(
      (pod) =>
        pod.namespace === probe.namespace &&
        selector.every(([key, value]) => pod.labels[key] === value)
    );
    if (matching.length === 0) {
      return `no pods match service ${probe.service} selector`;
    }
    const ready = matching.filter((pod) => pod.ready).length;
    if (ready === 0) {
      return `0/${matching.length} pods ready`;
    }
    return null;
  });

// The probe's verdict in the words the card shows. A network-level failure
// keeps the API-derived "healthy": default-deny ingress is a filter, not an
// outage, and the detail says the probe did not run.
const healthForProbe = (
  result: ProbeResult,
  path: string,
  url: string
): DevToolHealth => {
  if (result.kind === "ok") {
    return {
      detail: `health ${path} → ${result.status}`,
      status: "healthy",
      url,
    };
  }
  if (result.kind === "http-error") {
    return {
      detail: `health ${path} → ${result.status}`,
      status: "unhealthy",
      url,
    };
  }
  return {
    detail: `pods ready · ${path} not probed (${result.reason})`,
    status: "healthy",
    url,
  };
};

// One pass over the catalogue. Service lookups and the pod list are shared
// across tools because several cards can front the same Service, and one
// evaluation should read each object once.
export const evaluateTools = (
  tools: readonly DevTool[],
  source: DevToolsSource,
  tailnet: string | null
): Effect.Effect<readonly DevToolState[], DevToolsError> =>
  Effect.gen(function* () {
    const pods = yield* Effect.cached(source.listPods);
    const services = new Map<
      string,
      Effect.Effect<ServiceView, DevToolsError>
    >();
    for (const tool of tools) {
      if (!tool.enabled || tool.probe === null) {
        continue;
      }
      if (resolveToolUrl(tool.urlTemplate, tailnet) === null) {
        continue;
      }
      const key = serviceKey(tool.probe);
      if (services.has(key)) {
        continue;
      }
      services.set(
        key,
        yield* Effect.cached(
          source.getService(tool.probe.service, tool.probe.namespace)
        )
      );
    }

    const evaluateOne = (
      tool: DevTool
    ): Effect.Effect<DevToolState, DevToolsError> =>
      Effect.gen(function* () {
        const url = resolveToolUrl(tool.urlTemplate, tailnet);
        if (!tool.enabled) {
          return {
            health: {
              detail: `intentionally disabled — needs ${tool.dependsOn}`,
              status: "disabled",
              url,
            },
            tool,
          };
        }
        if (url === null) {
          return {
            health: {
              detail:
                "tailnet hostname not discovered yet (set PANEL_TAILNET_NAME to override)",
              status: "unconfigured",
              url: null,
            },
            tool,
          };
        }
        if (tool.probe === null) {
          return {
            health: {
              detail: `no health check configured — needs ${tool.dependsOn}`,
              status: "unconfigured",
              url,
            },
            tool,
          };
        }
        const lookup = services.get(serviceKey(tool.probe));
        if (lookup === undefined) {
          return yield* Effect.die(
            new Error("devtools: a service lookup was not prepared")
          );
        }
        const service = yield* Effect.result(lookup);
        if (Result.isFailure(service)) {
          return {
            health: {
              detail: `dependency not deployed: service ${tool.probe.service}/${tool.probe.namespace} (${service.failure.message})`,
              status: "unconfigured",
              url,
            },
            tool,
          };
        }
        if (!service.success.ports.includes(tool.probe.port)) {
          const declared = service.success.ports.join(", ") || "none";
          return {
            health: {
              detail: `catalog port ${tool.probe.port} is not declared on service ${tool.probe.service} (declared: ${declared})`,
              status: "unconfigured",
              url,
            },
            tool,
          };
        }
        const readiness = yield* readinessDetail(
          tool.probe,
          service.success,
          pods
        );
        if (readiness !== null) {
          return {
            health: { detail: readiness, status: "unhealthy", url },
            tool,
          };
        }
        const probed = yield* source.probe(tool.probe);
        return { health: healthForProbe(probed, tool.probe.path, url), tool };
      });

    return yield* Effect.forEach(tools, evaluateOne, {
      concurrency: "unbounded",
    });
  });

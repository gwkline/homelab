import { Effect } from "effect";
// The fixture Kubernetes API server: the world served over the real
// list-and-watch wire format, so the console's live boundary runs
// unmodified against it. Nodes and pods render through the kinds'
// fixture renderers (scenario-aware, one source for the wire shape);
// the app kinds serve their static fixture collections. The
// api-denied scenario answers every request with 403 — the refusal
// the fold must surface as itself, never as silence or an empty list.
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { CRONJOBS } from "../kinds/cronjob.ts";
import { DAEMONSETS } from "../kinds/daemonset.ts";
import { DEPLOYMENTS } from "../kinds/deployment.ts";
import { EVENTS } from "../kinds/event.ts";
import { INGRESSES } from "../kinds/ingress.ts";
import { JOBS } from "../kinds/job.ts";
import { NAMESPACES } from "../kinds/namespace.ts";
import { NETWORK_POLICIES } from "../kinds/networkpolicy.ts";
import { nodeObject } from "../kinds/node.ts";
import { podObject } from "../kinds/pod.ts";
import { PERSISTENT_VOLUMES } from "../kinds/pv.ts";
import { PVCS } from "../kinds/pvc.ts";
import { REPLICASETS } from "../kinds/replicaset.ts";
import { SERVICES } from "../kinds/service.ts";
import { STATEFULSETS } from "../kinds/statefulset.ts";
import type { ScenarioName } from "../scenario.ts";
import { scenarioWorld } from "../scenario.ts";
import type { Routes } from "./http.ts";
import { quietWatch } from "./http.ts";

const listJson = (items: readonly unknown[]): unknown => ({
  apiVersion: "v1",
  items,
  kind: "List",
  metadata: { resourceVersion: "1" },
});

// One endpoint: the list, or — when the query carries watch — the
// held-open watch connection a real API server keeps silent.
const serveKind =
  (items: () => readonly unknown[], down: boolean) =>
  (
    request: HttpServerRequest.HttpServerRequest
  ): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
    if (down) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { message: "fixture: the api-denied scenario", reason: "Forbidden" },
          { status: 403 }
        )
      );
    }
    const watching = new URL(request.url, "http://fixture").searchParams.has(
      "watch"
    );
    if (watching) {
      return Effect.succeed(
        HttpServerResponse.stream(quietWatch(), {
          contentType: "application/json",
        })
      );
    }
    return Effect.succeed(HttpServerResponse.jsonUnsafe(listJson(items())));
  };

export const kubernetesRoutes = (scenario: ScenarioName): Routes => {
  const { flags, world } = scenarioWorld(scenario);
  return HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add(
        "GET",
        "/api/v1/nodes",
        serveKind(() => world.machines.map(nodeObject), flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/pods",
        serveKind(() => world.pods.map(podObject), flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/namespaces",
        serveKind(() => NAMESPACES, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/apps/v1/deployments",
        serveKind(() => DEPLOYMENTS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/apps/v1/statefulsets",
        serveKind(() => STATEFULSETS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/apps/v1/daemonsets",
        serveKind(() => DAEMONSETS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/apps/v1/replicasets",
        serveKind(() => REPLICASETS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/networking.k8s.io/v1/ingresses",
        serveKind(() => INGRESSES, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/batch/v1/jobs",
        serveKind(() => JOBS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/services",
        serveKind(() => SERVICES, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/batch/v1/cronjobs",
        serveKind(() => CRONJOBS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/apis/networking.k8s.io/v1/networkpolicies",
        serveKind(() => NETWORK_POLICIES, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/persistentvolumeclaims",
        serveKind(() => PVCS, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/persistentvolumes",
        serveKind(() => PERSISTENT_VOLUMES, flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/events",
        serveKind(() => EVENTS, flags.kubernetesDown)
      );
    })
  );
};

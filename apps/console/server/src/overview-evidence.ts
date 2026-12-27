// Read-only, sanitized aggregates for the Overview page. Only times, states,
// byte counts and commit ids leave this module: no messages, paths or env.
import { NodeFileSystem } from "@effect/platform-node";
import { overviewEvidencePath } from "@homelab/api/overview";
import type { OverviewEvidence } from "@homelab/api/overview";
import { reachabilityChecks } from "@homelab/api/reachability";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Clock, Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";

import { kubeTransport } from "./action-kube-transport.ts";
import { callerAuth, callerFrom } from "./auth/caller.ts";
import { CronJobs, datasetsFrom, Jobs } from "./overview-datasets.ts";
import { deployFrom, PassConfig, Workloads } from "./overview-deploy.ts";
import {
  exposureFrom,
  Ingresses,
  PlacedPods,
  Services,
} from "./overview-exposure.ts";
import { iso } from "./overview-kube.ts";
import { Events, Pods, StatefulSets, workFrom } from "./overview-work.ts";
import { evidenceFor, ReachabilityStore } from "./reachability-store.ts";

const workName = "work-t3code";

// Each source fails alone: a 403 or outage blanks only what it fed.
const gather = Effect.gen(function* () {
  const send = yield* kubeTransport;
  const metrics = yield* VictoriaMetrics;
  const store = yield* ReachabilityStore;
  const orNull = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.orElseSucceed((): A | null => null));
  const read = <S extends Schema.Constraint>(schema: S, path: string) =>
    orNull(
      send(HttpClientRequest.get(path)).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(schema))
      )
    );
  const items = <A, R>(
    body: Effect.Effect<{ readonly items: A } | null, never, R>
  ) => body.pipe(Effect.map((list) => list?.items ?? null));
  const instant = (promql: string) => metrics.queryInstantLabeled({ promql });
  const claims =
    'kubelet_volume_stats_available_bytes{namespace="work",persistentvolumeclaim=~"(data|t3state)-work-t3code-ssd"}';
  const samples = orNull(
    Effect.all(
      {
        available: instant(claims),
        ephemeralUsed: instant(
          `max(container_fs_usage_bytes{namespace="work",pod="${workName}-0",container="${workName}"})`
        ),
        observedAt: instant(`min(timestamp(${claims}))`),
      },
      { concurrency: "unbounded" }
    )
  );
  const source = yield* Effect.all(
    {
      config: read(
        PassConfig,
        "/api/v1/namespaces/agents/configmaps/deployer-rollback"
      ),
      cronJobs: items(
        read(Schema.Struct({ items: CronJobs }), "/apis/batch/v1/cronjobs")
      ),
      deployments: items(
        read(Schema.Struct({ items: Workloads }), "/apis/apps/v1/deployments")
      ),
      events: items(
        read(
          Schema.Struct({ items: Events }),
          "/api/v1/namespaces/work/events?fieldSelector=reason%3DEvicted"
        )
      ),
      ingresses: items(
        read(
          Schema.Struct({ items: Ingresses }),
          "/apis/networking.k8s.io/v1/ingresses"
        )
      ),
      jobs: items(read(Schema.Struct({ items: Jobs }), "/apis/batch/v1/jobs")),
      placedPods: items(
        read(Schema.Struct({ items: PlacedPods }), "/api/v1/pods")
      ),
      pods: items(
        read(Schema.Struct({ items: Pods }), "/api/v1/namespaces/work/pods")
      ),
      probes: orNull(store.latest),
      samples,
      services: items(
        read(Schema.Struct({ items: Services }), "/api/v1/services")
      ),
      statefulSetTemplates: items(
        read(
          Schema.Struct({ items: StatefulSets }),
          "/apis/apps/v1/namespaces/work/statefulsets"
        )
      ),
      statefulSets: items(
        read(Schema.Struct({ items: Workloads }), "/apis/apps/v1/statefulsets")
      ),
    },
    { concurrency: 4 }
  );
  const now = yield* Clock.currentTimeMillis;
  return {
    datasets: datasetsFrom(source.cronJobs, source.jobs, now),
    deploy: deployFrom(
      source.deployments && source.statefulSets
        ? [...source.deployments, ...source.statefulSets]
        : null,
      source.config
    ),
    exposure: exposureFrom(
      source.ingresses,
      source.services,
      source.placedPods
    ),
    generatedAt: iso(now),
    routes: reachabilityChecks.map((check) =>
      evidenceFor(check, source.probes, now)
    ),
    work: workFrom(
      source.samples,
      source.statefulSetTemplates,
      source.pods,
      source.events
    ),
  } satisfies OverviewEvidence;
});

const evidenceRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    // Shared by every open page, so tabs do not multiply cluster reads.
    const context = yield* Effect.context<Effect.Services<typeof gather>>();
    const cached = yield* Effect.cachedWithTTL(
      Effect.provide(gather, context),
      "30 seconds"
    );
    const respond = cached.pipe(
      Effect.map((evidence) =>
        HttpServerResponse.jsonUnsafe(evidence, {
          headers: { "cache-control": "private, no-store" },
        })
      ),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))
    );
    return HttpRouter.use((router) =>
      router.add("GET", overviewEvidencePath, (request) =>
        callerFrom(auth, request.headers).pipe(
          Effect.matchEffect({
            onFailure: () =>
              Effect.succeed(HttpServerResponse.empty({ status: 403 })),
            onSuccess: () => respond,
          })
        )
      )
    );
  })
);

export const overviewEvidenceRoute = <E, R>(
  reachability: Layer.Layer<ReachabilityStore, E, R>
) =>
  evidenceRoute.pipe(
    Layer.provide(reachability),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeFileSystem.layer)
  );

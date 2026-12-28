import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { coreModules, extraModules, knowledgeModule } from "../src/modules.ts";
import { KustomizeRender, kustomize } from "../src/objects.ts";

export const renderOptions = {
  excludeTestServices: true,
  timeout: "60 seconds",
} as const;

export const KustomizeCache = Layer.effect(
  KustomizeRender,
  Effect.gen(function* makeCache() {
    const render = yield* KustomizeRender;
    const results = new Map<string, ReturnType<typeof render>>();
    return Effect.fnUntraced(function* cachedRender(base: string, cwd: string) {
      const key = `${path.resolve(cwd)}\0${base}`;
      let cached = results.get(key);
      if (cached === undefined) {
        cached = yield* Effect.cached(
          render(base, cwd).pipe(
            Effect.onError(() => Effect.sync(() => results.delete(key)))
          )
        );
        results.set(key, cached);
      }
      return structuredClone(yield* cached);
    });
  })
);

// Renderers build the bases one at a time; filling the cache up front runs
// those kubectl processes side by side.
export const RenderFixtures = Layer.effectDiscard(
  Effect.forEach(
    [
      "clusters/home/base",
      "deploy/postgres/base",
      ...[...coreModules, knowledgeModule, ...extraModules].flatMap((module) =>
        "base" in module ? [module.base] : []
      ),
    ],
    (base) => kustomize(base),
    { concurrency: 4, discard: true }
  )
).pipe(
  Layer.provideMerge(KustomizeCache),
  Layer.provideMerge(ProcessLive),
  Layer.provideMerge(NodeServices.layer)
);

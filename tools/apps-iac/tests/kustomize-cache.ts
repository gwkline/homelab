import path from "node:path";

import { Process } from "@homelab/process";
import type { CommandResult } from "@homelab/process/command";
import { Effect, Layer } from "effect";

import { coreModules, extraModules, knowledgeModule } from "../src/modules.ts";
import { kustomize } from "../src/objects.ts";

export const KustomizeCache = Layer.effect(
  Process,
  Effect.gen(function* makeCache() {
    const process = yield* Process;
    const results = new Map<string, Map<string, CommandResult>>();
    return Process.of({
      run: (spec) => {
        const { args, command, cwd, ...options } = spec;
        const [action, base] = args;
        if (
          command !== "kubectl" ||
          action !== "kustomize" ||
          args.length !== 2 ||
          base === undefined ||
          Object.keys(options).length > 0
        ) {
          return process.run(spec);
        }
        return Effect.gen(function* cachedRender() {
          const key = path.resolve(cwd ?? ".");
          const renders = results.get(key);
          const cached = renders?.get(base);
          if (cached !== undefined) {
            return cached;
          }
          const result = yield* process.run(spec);
          if (result.exitCode === 0) {
            const current = results.get(key) ?? new Map();
            results.set(key, current.set(base, result));
          }
          return result;
        });
      },
    });
  })
);

// Renderers build the bases one at a time; filling the cache up front runs
// those kubectl processes side by side.
export const PrewarmedKustomizeCache = Layer.effectDiscard(
  Effect.forEach(
    [...coreModules, knowledgeModule, ...extraModules],
    (module) => ("base" in module ? kustomize(module.base) : Effect.void),
    { concurrency: 8, discard: true }
  )
).pipe(Layer.provideMerge(KustomizeCache));

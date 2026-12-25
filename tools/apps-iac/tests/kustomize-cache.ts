import path from "node:path";

import { Process } from "@homelab/process";
import type { CommandResult } from "@homelab/process/command";
import { Effect, Layer } from "effect";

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
            if (renders === undefined) {
              results.set(key, new Map([[base, result]]));
            } else {
              renders.set(base, result);
            }
          }
          return result;
        });
      },
    });
  })
);

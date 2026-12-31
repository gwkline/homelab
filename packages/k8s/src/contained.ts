// A throw nobody typed would end the whole watch without a status. As a watch
// failure it is one more drop: the other watch or the next attempt carries on.
import { Effect, Stream } from "effect";

import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";

export const contained = <A, R>(
  path: string,
  stream: () => Stream.Stream<A, KubernetesError, R>
): Stream.Stream<A, KubernetesError, R> =>
  Stream.suspend(stream).pipe(
    Stream.catchDefect((defect) =>
      Stream.unwrap(
        Effect.as(
          Effect.logError(`the watch of ${path} threw`, defect),
          Stream.fail(
            kubernetesError("watch", `the watch of ${path} failed unexpectedly`)
          )
        )
      )
    )
  );

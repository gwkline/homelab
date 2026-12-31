// A throw nobody typed would end the whole watch without a status. As a watch
// failure it is one more drop: the other watch or the next attempt carries on.
import { Cause, Effect, Stream } from "effect";

import { isPermanent, kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";

const CLASSES = [
  AggregateError,
  EvalError,
  RangeError,
  ReferenceError,
  SyntaxError,
  TypeError,
  URIError,
  Error,
];

// A thrown value may quote the object it choked on, in its own `name` as much
// as its message, so only these built-in names ever reach a log.
const classOf = (defect: unknown): string =>
  CLASSES.find((known) => defect instanceof known)?.name ??
  "a value that is not an Error";

export const contained = <A, R>(
  path: string,
  stream: () => Stream.Stream<A, KubernetesError, R>
): Stream.Stream<A, KubernetesError, R> =>
  Stream.suspend(stream).pipe(
    Stream.catchCause((cause) => {
      const thrown = cause.reasons.filter(Cause.isDieReason);
      // A refusal needs someone to act, whatever else failed alongside it.
      const refused = cause.reasons
        .filter(Cause.isFailReason)
        .find(({ error }) => isPermanent(error))?.error;
      if (thrown.length === 0 && refused === undefined) {
        return Stream.failCause(cause);
      }
      const logged = Effect.forEach(
        thrown,
        ({ defect }) =>
          Effect.logError(`the watch of ${path} threw ${classOf(defect)}`),
        { discard: true }
      );
      const failure =
        refused ??
        kubernetesError("watch", `the watch of ${path} failed unexpectedly`);
      return Stream.unwrap(Effect.as(logged, Stream.fail(failure)));
    })
  );

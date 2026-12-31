// One watch connection, as the items its lines carry.
import { Effect, Stream } from "effect";
import { HttpClient } from "effect/http";

import { apiRequest, connect, releasedOnFailure } from "./endpoint.ts";
import type { Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import { identify } from "./identities.ts";
import type { Identities } from "./identities.ts";
import { checkedStatus, REQUEST_TIMEOUT } from "./list.ts";
import type { KindSpec } from "./registry.ts";
import { eventFor } from "./watch-event.ts";
import type { Change } from "./watch-event.ts";

export const openWatch = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  { decode, path }: KindSpec<A>,
  query: string
) =>
  Effect.gen(function* () {
    const connected = yield* connect(endpoint);
    const unopened = () =>
      kubernetesError("watch", `cannot open the watch connection for ${path}`);
    const response = yield* apiRequest(connected, `${path}?${query}`).pipe(
      HttpClient.withScope(client).execute,
      Effect.mapError(unopened),
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () => Effect.fail(unopened()),
      }),
      Effect.flatMap((opened) => checkedStatus(opened, "watch", path)),
      releasedOnFailure
    );
    return response.stream.pipe(
      Stream.mapError(() =>
        kubernetesError("watch", `the watch stream for ${path} broke`)
      ),
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.trim() !== ""),
      Stream.mapEffect((line) => eventFor(line, decode))
    );
  });

// A change holds to the identities already held: one that contradicts them
// ends the attempt, and the next one reads the truth afresh.
export const keyOf = <A>(
  identities: Identities,
  change: Change<A>,
  path: string
) => {
  const identified = identify(identities, change);
  return identified._tag === "refused"
    ? Effect.fail(
        kubernetesError(
          "watch",
          `the watch stream for ${path} ${identified.reason}`
        )
      )
    : Effect.succeed(identified._tag === "object" ? identified.key : undefined);
};

export const closed = (path: string) =>
  Stream.fail(kubernetesError("watch", `the watch stream for ${path} closed`));

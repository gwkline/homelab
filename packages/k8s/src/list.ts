// One list of a kind: what is polled, and what a watch starts from.
import { Cause, Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { ListJson, objectRef } from "./decode.ts";
import { apiRequest, connect } from "./endpoint.ts";
import type { Connected, Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";
import { identify, noIdentities } from "./identities.ts";
import { applyChange } from "./objects.ts";
import type { Objects } from "./objects.ts";
import type { KindSpec } from "./registry.ts";

export const REQUEST_TIMEOUT = "10 seconds";
// For the whole body, which a large collection takes a while to send but a
// stalled connection never ends.
const BODY_TIMEOUT = "60 seconds";

// Every response is checked: a 401/403 must surface as itself, never as
// an empty list or a decode failure.
export const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse,
  kind: "list" | "watch",
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      kubernetesError(
        kind,
        `the API server answered ${status} for ${path}`,
        status
      )
    );
  }
  return Effect.succeed(response);
};

const listOnce = (
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string
): Effect.Effect<typeof ListJson.Type, KubernetesError> => {
  const timedOut = () =>
    Effect.fail(kubernetesError("list", `timed out listing ${path}`));
  return apiRequest(connected, path).pipe(
    HttpClient.withScope(client).execute,
    // Before the timeout check: a timeout must stay a timeout, not be
    // relabelled as unreachable by the transport-error mapping below.
    Effect.mapError(() =>
      kubernetesError("list", `cannot reach the API server listing ${path}`)
    ),
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: timedOut }),
    Effect.flatMap((response) => checkedStatus(response, "list", path)),
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(ListJson)(response).pipe(
        Effect.mapError(() =>
          kubernetesError("decode", `malformed JSON listing ${path}`)
        ),
        Effect.timeoutOrElse({ duration: BODY_TIMEOUT, orElse: timedOut })
      )
    ),
    // Aborts a refused answer's body, which nothing reads.
    Effect.scoped
  );
};

export const snapshot = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>
) =>
  Effect.gen(function* () {
    const connected = yield* connect(endpoint);
    const listed = yield* listOnce(client, connected, spec.path);
    const objects: Objects<A> = new Map();
    const identities = noIdentities();
    // One undecodable item in the snapshot is skipped with a warning,
    // exactly like the watch path: a malformed object must never fail
    // the attempt, because a transient list failure would re-list
    // forever against the same object.
    for (const item of listed.items) {
      const ref = objectRef(item);
      const value = yield* spec.decode(item).pipe(
        Effect.tapCause((cause) =>
          Effect.logWarning(
            `skipping an undecodable object in the ${spec.path} snapshot: ${Cause.squash(cause)}`
          )
        ),
        Effect.option
      );
      const change = { ref, type: "ADDED", value } as const;
      const identified = identify(identities, change);
      applyChange(
        objects,
        identified._tag === "object" ? identified.key : undefined,
        change
      );
    }
    const { resourceVersion } = listed.metadata;
    return { identities, objects, resourceVersion };
  });

export type Listed<A> = Effect.Success<ReturnType<typeof snapshot<A>>>;

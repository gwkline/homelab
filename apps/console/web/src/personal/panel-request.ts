import { InlineAlert } from "@homelab/design/InlineAlert";
import { Effect, Schema } from "effect";
import type { HttpClientRequest } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import type { Html } from "effect/ui/html";

export const PanelState = Schema.Literals([
  "loading",
  "ready",
  "denied",
  "disabled",
  "error",
]);
type PanelState = typeof PanelState.Type;

export const sendPrivate = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
    })
  );

export const readPrivate = <A, I>(
  schema: Schema.Codec<A, I>,
  request: Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    unknown,
    HttpClient.HttpClient
  >
) =>
  Effect.gen(function* () {
    const response = yield* request;
    if (response.status !== 200) {
      if (response.status === 403) {
        return { data: null, state: "denied" } as const;
      }
      return {
        data: null,
        state: response.status === 409 ? "disabled" : "error",
      } as const;
    }
    const data = yield* HttpClientResponse.schemaBodyJson(schema)(response);
    return { data, state: "ready" } as const;
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.orElseSucceed(() => ({ data: null, state: "error" as const }))
  );

export const panelNotice = <M>(
  h: Html.H<M>,
  state: PanelState,
  subject: string
) => {
  switch (state) {
    case "loading": {
      return h.p.attrs({ role: "status" }).children("Loading…");
    }
    case "denied": {
      return InlineAlert(h, {
        kind: "warn",
        reason: `Only the Console owner can access ${subject}.`,
      });
    }
    case "disabled": {
      return InlineAlert(h, {
        kind: "neutral",
        reason: `${subject} is disabled.`,
      });
    }
    case "error": {
      return InlineAlert(h, {
        kind: "danger",
        reason: `Could not load ${subject}.`,
        role: "alert",
      });
    }
    default: {
      return null;
    }
  }
};

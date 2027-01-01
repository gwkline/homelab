import { PhotosProblem } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import type { HttpClient } from "effect/http";

const isProblem = Schema.is(PhotosProblem);

export const load = <S extends Schema.Top>(
  client: HttpClient.HttpClient,
  url: string,
  schema: S
) =>
  client.get(url).pipe(
    Effect.flatMap((response) => {
      if (response.status === 200) {
        return HttpClientResponse.schemaBodyJson(schema)(response);
      }
      if (response.status === 401 || response.status === 403) {
        return Effect.fail({ state: "denied" } satisfies PhotosProblem);
      }
      return HttpClientResponse.schemaBodyJson(PhotosProblem)(response).pipe(
        Effect.flatMap(Effect.fail)
      );
    }),
    Effect.timeout("15 seconds"),
    Effect.mapError((error): PhotosProblem =>
      isProblem(error) ? error : { state: "unreachable" }
    )
  );

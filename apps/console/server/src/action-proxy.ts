import { ByteSize, Config, Effect, FileSystem, Layer } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { callerAuth, tailnetCallerFrom } from "./auth/caller.ts";

export const actionProxy = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const fs = yield* FileSystem.FileSystem;
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* Config.String("CONSOLE_ACTION_EXECUTOR").pipe(
      Config.option
    );
    return HttpRouter.use((router) =>
      router.add("POST", "/rpc/actions", (request) =>
        Effect.gen(function* () {
          if (endpoint._tag === "None") {
            return HttpServerResponse.empty({ status: 503 });
          }
          const caller = yield* Effect.result(
            tailnetCallerFrom(auth, request.headers, {
              checkOrigin: true,
            }).pipe(Effect.provideService(FileSystem.FileSystem, fs))
          );
          const login = request.headers["tailscale-user-login"];
          if (caller._tag === "Failure" || !login) {
            return HttpServerResponse.empty({ status: 403 });
          }
          const body = yield* request.text.pipe(
            Effect.provideService(
              HttpServerRequest.MaxBodySize,
              ByteSize.kibibytes(8)
            )
          );
          return yield* HttpClientRequest.post(endpoint.value).pipe(
            HttpClientRequest.bodyText(body, "application/json"),
            HttpClientRequest.setHeaders({
              "sec-fetch-site": "same-origin",
              "tailscale-user-login": login,
            }),
            client.execute,
            Effect.flatMap((response) =>
              Effect.map(response.text, (content) =>
                HttpServerResponse.text(content, {
                  contentType: "application/json",
                  status: response.status,
                })
              )
            ),
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "error",
            }),
            Effect.orElseSucceed(() =>
              HttpServerResponse.empty({ status: 503 })
            )
          );
        }).pipe(
          Effect.match({
            onFailure: ({ reason }) =>
              HttpServerResponse.empty({
                status:
                  reason._tag === "RequestParseError" &&
                  reason.reason === "BodyTooLarge"
                    ? 413
                    : 400,
              }),
            onSuccess: (response) => response,
          })
        )
      )
    );
  })
).pipe(Layer.provide(FetchHttpClient.layer));

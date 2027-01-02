import { Effect, Layer } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import type { HttpClient } from "effect/http";
import { TestHost, TestQuery } from "effect/ui/testing";
import { expect } from "vitest";

import { personalTasksRoutes } from "../../server/src/personal/tasks-route.ts";
import { personalTrackerRoutes } from "../../server/src/personal/tracker-route.ts";
import { enabled, owner, personalApp } from "./personal-app.ts";

export const withPersonal = <A, E>(
  effect: (
    settle: typeof TestHost.settle
  ) => Effect.Effect<
    A,
    E,
    | TestHost.TestHost
    | TestQuery.TestQuery
    | HttpClient.HttpClient
    | Scope.Scope
  >,
  config = enabled,
  login = owner
) =>
  Effect.gen(function* () {
    const { send } = yield* personalApp(
      Layer.merge(personalTasksRoutes(), personalTrackerRoutes()),
      config
    );
    const requests: Promise<Response>[] = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      expect(init).toMatchObject({
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      });
      const url = new URL(String(input));
      expect(url.origin).toBe("https://console.example.test");
      const response = send(url.pathname + url.search, init, login);
      requests.push(response);
      return response;
    };
    const settle = Effect.gen(function* () {
      yield* TestHost.settle;
      while (requests.length > 0) {
        const pending = requests.splice(0);
        yield* Effect.promise(() => Promise.all(pending));
        yield* TestHost.settle;
      }
    });
    return yield* effect(settle).pipe(
      Effect.provide(
        Layer.mergeAll(
          FetchHttpClient.layer,
          TestHost.layer(),
          TestQuery.layer()
        )
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch)
    );
  }).pipe(Effect.scoped);

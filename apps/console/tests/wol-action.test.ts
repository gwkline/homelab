import { it } from "@effect/vitest";
import { ActionActor, ActionRpcs } from "@homelab/api/actions";
import type { AuditEntry } from "@homelab/api/actions";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Schema,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpRouter,
} from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { assert } from "vitest";

import { listActionAudit } from "../server/src/action-audit.ts";
import {
  actionCallerLayer,
  actionSerialization,
} from "../server/src/action-server.ts";
import { wolActions } from "../server/src/wol-action.ts";
import { auditTransport } from "./support/wol-audit.ts";

const alias = "desktop";
const endpoint = "https://sender.example.test/wake";
const token = "fixture-wake-token";
const valid = { alias, confirmation: alias };
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const env = {
  CONSOLE_AUTH_DIR: "/fixture",
  CONSOLE_TRUST_TAILNET_LOGIN: "true",
  CONSOLE_WOL_ALLOWED_ALIASES: alias,
  CONSOLE_WOL_ENABLED: "true",
  CONSOLE_WOL_OWNER: "owner",
  CONSOLE_WOL_SENDER_TOKEN_FILE: "/fixture/token",
  CONSOLE_WOL_SENDER_URL: endpoint,
};
const fs = FileSystem.layerNoop({
  readFileString: (path) =>
    Effect.succeed(
      path === env.CONSOLE_WOL_SENDER_TOKEN_FILE
        ? token
        : "owner=owner@example.test\noperator=operator@example.test"
    ),
});
const config = (values: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromEnvRecord(values));

const observeFetch = (fetch: typeof globalThis.fetch) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
  );

const wakeRpcs = ActionRpcs.omit(
  "CanExecuteActions",
  "ExecuteAction",
  "GetBackupStatus",
  "GetDeployerStatus",
  "GetPvcStatus",
  "ListHermesRuns",
  "StartHermesTask"
);

it.effect(
  "the Wake RPC requires authenticated same-origin owner confirmation",
  () =>
    Effect.gen(function* () {
      const audit: AuditEntry[] = [];
      const requests: Request[] = [];
      const fetch: typeof globalThis.fetch = (input, init) => {
        requests.push(new Request(input, init));
        return Promise.resolve(new Response(null, { status: 204 }));
      };
      const send = auditTransport(audit);
      const handlers = wakeRpcs.toLayer(
        wolActions(new Set(["owner", "operator"]), send).pipe(
          Effect.map((wake) => ({
            ...wake,
            ListActionAudit: () => listActionAudit(send),
          }))
        )
      );
      const app = HttpRouter.toWebHandler(
        RpcServer.layerHttp({
          group: wakeRpcs,
          path: "/rpc/actions",
          protocol: "http",
        }).pipe(
          Layer.provide(handlers),
          Layer.provide(actionCallerLayer),
          Layer.provide(
            Layer.mergeAll(
              config(env),
              fs,
              observeFetch(fetch),
              Layer.succeed(
                RpcSerialization.RpcSerialization,
                actionSerialization
              )
            )
          )
        ),
        { disableLogger: true }
      );
      yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
      const owner = {
        "sec-fetch-site": "same-origin",
        "tailscale-user-login": "owner@example.test",
      };
      const call = (
        payload: unknown,
        headers: Record<string, string> = owner,
        tag = "WakeMachine"
      ) =>
        Effect.promise(() =>
          app.handler(
            new Request("https://console.example.test/rpc/actions", {
              body: encodeJson([
                { _tag: "Request", headers: [], id: "1", payload, tag },
              ]),
              headers: {
                "content-type": "application/json",
                host: "console.example.test",
                ...headers,
              },
              method: "POST",
            })
          )
        ).pipe(
          Effect.flatMap((response) => Effect.promise(() => response.text()))
        );
      assert.include(yield* call(valid, {}), "forbidden");
      assert.include(
        yield* call(valid, {
          ...owner,
          "tailscale-user-login": "operator@example.test",
        }),
        "forbidden"
      );
      assert.include(
        yield* call(valid, { ...owner, "sec-fetch-site": "cross-site" }),
        "forbidden"
      );
      assert.include(
        yield* call(valid, {
          ...owner,
          origin: "https://elsewhere.example.test",
        }),
        "forbidden"
      );
      assert.include(
        yield* call({ alias, confirmation: "other" }),
        "confirmation-required"
      );
      assert.notInclude(yield* call({ alias }), '"_tag":"Success"');
      for (const key of ["mac", "ip", "broadcast", "port"]) {
        assert.notInclude(
          yield* call({ ...valid, [key]: "rejected" }),
          '"_tag":"Success"'
        );
      }
      assert.include(
        yield* call({ alias: "unknown", confirmation: "unknown" }),
        "not-eligible"
      );
      assert.include(
        yield* call({ alias }, owner, "GetWakeStatus"),
        '"value":null'
      );
      assert.isEmpty(requests);
      assert.isEmpty(audit);
      assert.include(yield* call(valid), '"phase":"sent"');
      assert.include(
        yield* call({ alias }, owner, "GetWakeStatus"),
        '"phase":"sent"'
      );
      assert.include(yield* call(valid), "conflict");
      assert.lengthOf(requests, 1);
      assert.equal(requests[0]?.redirect, "error");
      assert.equal(
        requests[0]?.headers.get("authorization"),
        `Bearer ${token}`
      );
      const [request] = requests;
      assert.isDefined(request);
      assert.deepEqual(yield* Effect.promise(() => request.json()), {
        alias,
      });
      assert.deepEqual(
        audit.map(({ phase }) => phase),
        ["requested", "succeeded"]
      );
      const readback = yield* call(null, owner, "ListActionAudit");
      assert.include(readback, '"action":"WakeMachine"');
      assert.include(readback, '"actor":"owner"');
      assert.include(readback, '"phase":"requested"');
      assert.include(readback, '"phase":"succeeded"');
      assert.include(readback, '"name":"desktop"');
    })
);

it.effect(
  "deduplicates in-flight wake and does not claim an unreachable sender sent a packet",
  () =>
    Effect.gen(function* () {
      const audit: AuditEntry[] = [];
      const entered = yield* Deferred.make<null>();
      const finish = yield* Deferred.make<null>();
      const client = HttpClient.make((request) =>
        Deferred.succeed(entered, null).pipe(
          Effect.andThen(Deferred.await(finish)),
          Effect.andThen(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            })
          )
        )
      );
      const service = yield* wolActions(
        new Set(["owner"]),
        auditTransport(audit)
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            config(env),
            fs,
            Layer.succeed(HttpClient.HttpClient, client)
          )
        )
      );
      const request = service.WakeMachine(valid).pipe(Effect.result);
      const running = yield* Effect.forkChild(request);
      yield* Deferred.await(entered);
      assert.deepInclude(yield* service.GetWakeStatus({ alias }), {
        phase: "requested",
        sentAt: null,
      });
      assert.deepInclude(yield* Effect.flip(service.WakeMachine(valid)), {
        code: "conflict",
      });
      yield* Deferred.succeed(finish, null);
      const result = yield* Fiber.join(running);
      assert.deepInclude(result, { _tag: "Failure" });
      if (result._tag === "Failure") {
        assert.deepInclude(result.failure, { code: "unavailable" });
      }
      assert.deepInclude(yield* service.GetWakeStatus({ alias }), {
        phase: "requested",
        sentAt: null,
      });
      assert.deepEqual(
        audit.map(({ phase }) => phase),
        ["requested", "unknown"]
      );
    }).pipe(Effect.provideService(ActionActor, "owner"))
);

it.effect(
  "stays disabled without opt-in and denies an owner outside the action actor list",
  () =>
    Effect.gen(function* () {
      const audit: AuditEntry[] = [];
      const fetch: typeof globalThis.fetch = () =>
        Promise.reject(new Error("must not dispatch"));
      const handlers = (values: Record<string, string>) =>
        wolActions(new Set(["operator"]), auditTransport(audit)).pipe(
          Effect.provide(
            Layer.mergeAll(config(values), fs, observeFetch(fetch))
          )
        );
      const disabled = yield* handlers({});
      assert.isNull(yield* disabled.GetWakeStatus({ alias }));
      assert.deepInclude(yield* Effect.flip(disabled.WakeMachine(valid)), {
        code: "unavailable",
      });
      const enabled = yield* handlers(env);
      assert.deepInclude(yield* Effect.flip(enabled.WakeMachine(valid)), {
        code: "forbidden",
      });
      assert.isEmpty(audit);
    }).pipe(Effect.provideService(ActionActor, "owner"))
);

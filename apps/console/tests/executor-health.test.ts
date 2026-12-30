import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import {
  ExecutorHealth,
  executorHealthPath,
} from "@homelab/api/executor-health";
import { ConfigProvider, Effect, FileSystem, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { expect, vi } from "vitest";

import {
  executorFixtureAccount,
  executorFixtureDashboard,
  executorFixtureEmail,
  executorFixtureError,
  executorFixtureHealth,
  executorFixtureOrg,
  executorFixtureSecret,
  executorFixtureTailnet,
  executorFixtureTimeMs,
  executorFixtureToken,
  executorFixtureUpstream as fixtures,
} from "../e2e/parity/executor-health-fixture.ts";
import { executorHealthRoutes } from "../server/src/executor/route.ts";

const origin = "http://executor.agents.svc:8080";
const contextPath = "/api/context";
const orgPath = `/api/organizations/${executorFixtureOrg}`;
const paths = [contextPath, `${orgPath}/apps`, `${orgPath}/inventory`];
const config = {
  CONSOLE_EXECUTOR_DASHBOARD_URL: executorFixtureDashboard,
  CONSOLE_EXECUTOR_HEALTH_ENABLED: "true",
  CONSOLE_EXECUTOR_ORG: executorFixtureOrg,
  CONSOLE_EXECUTOR_TOKEN: executorFixtureToken,
  CONSOLE_EXECUTOR_URL: origin,
  CONSOLE_TAILNET_NAME: executorFixtureTailnet,
};
const emptyFailure = {
  enabled: true,
  integrations: [],
  lastSuccessfulCheckAt: null,
  state: "endpoint_failure",
};
const decodeHealth = Schema.decodeEffect(Schema.fromJsonString(ExecutorHealth));
const owner = "owner@example.invalid";
const viewer = "viewer@example.invalid";
const setup = Effect.fnUntraced(function* (
  env: Record<string, string>,
  respond?: (path: string) => Response | Promise<Response> | undefined
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(
    `${dir}/users`,
    `owner=${owner}\nviewer=${viewer}\n`
  );
  const replies = new Map<string, unknown>([
    [contextPath, fixtures.context],
    [`${orgPath}/apps`, fixtures.apps],
    [`${orgPath}/inventory`, fixtures.inventory],
  ]);
  const fetcher = vi.fn<typeof fetch>((url) => {
    const path = new URL(String(url)).pathname;
    const body = replies.get(path);
    return Promise.resolve(
      respond?.(path) ??
        (body === undefined
          ? new Response(null, { status: 404 })
          : Response.json(body))
    );
  });
  const calls = () =>
    fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname);
  const app = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        executorHealthRoutes(
          fetcher,
          Effect.succeed(executorFixtureTimeMs)
        ).pipe(
          HttpRouter.provideRequest(NodeFileSystem.layer),
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({
                CONSOLE_AUTH_DIR: dir,
                CONSOLE_PERSONAL_OWNER: "owner",
                CONSOLE_TRUST_TAILNET_LOGIN: "true",
                ...env,
              })
            )
          )
        ),
        { disableLogger: true }
      )
    ),
    (handler) => Effect.promise(() => handler.dispose())
  );
  const request = (
    login: string | null = owner,
    method = "GET",
    site = "same-origin"
  ) =>
    Effect.promise(() =>
      app.handler(
        new Request(
          `https://console.example.invalid${executorHealthPath}?token=browser-query&url=https://other.example.invalid`,
          {
            headers: {
              authorization: "Bearer browser-header",
              cookie: "executor=browser-cookie",
              "sec-fetch-site": site,
              ...(login === null ? {} : { "tailscale-user-login": login }),
            },
            method,
          }
        )
      )
    );
  return { calls, fetcher, request };
});

it.effect(
  "requires a same-origin owner and defaults to off with no upstream access",
  () =>
    Effect.gen(function* () {
      const disabled = yield* setup({});
      const enabled = yield* setup(config);
      for (const login of [viewer, null]) {
        expect((yield* enabled.request(login)).status).toBe(403);
      }
      expect((yield* enabled.request(owner, "GET", "cross-site")).status).toBe(
        403
      );
      expect((yield* enabled.request(owner, "POST")).status).toBe(404);
      const response = yield* disabled.request();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store, private");
      expect(response.headers.get("content-security-policy")).toContain(
        "default-src 'none'"
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(yield* Effect.promise(() => response.json())).toEqual({
        ...emptyFailure,
        enabled: false,
        state: "disabled",
      });
      expect(disabled.calls()).toEqual([]);
      expect(enabled.calls()).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect(
  "projects only app slugs and check states after verifying context, using only the server token",
  () =>
    Effect.gen(function* () {
      const { fetcher, calls, request } = yield* setup(config);
      const response = yield* request();
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.text());
      expect(yield* decodeHealth(body, { onExcessProperty: "error" })).toEqual(
        executorFixtureHealth
      );
      for (const sensitive of [
        executorFixtureEmail,
        executorFixtureAccount,
        executorFixtureError,
        executorFixtureSecret,
        executorFixtureToken,
        "provider",
        "browser-",
      ]) {
        expect(body).not.toContain(sensitive);
      }
      expect(calls()).toEqual(paths);
      for (const [url, init] of fetcher.mock.calls) {
        expect(new URL(String(url)).origin).toBe(origin);
        expect(init).toMatchObject({
          credentials: "omit",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${executorFixtureToken}`,
          },
          method: "GET",
          redirect: "manual",
        });
      }
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect(
  "does not collect any apps or inventory for an unexpected org, malformed context, or redirect",
  () =>
    Effect.gen(function* () {
      for (const response of [
        Response.json({ ...fixtures.context, organization: "org_work" }),
        Response.json({ organization: executorFixtureOrg }),
        new Response(null, {
          headers: { location: `${origin}/unexpected` },
          status: 302,
        }),
      ]) {
        const { calls, request } = yield* setup(config, () => response);
        const result = yield* request();
        expect(yield* Effect.promise(() => result.json())).toEqual(
          emptyFailure
        );
        expect(calls()).toEqual([contextPath]);
      }
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect(
  "rejects non-allowlisted or decorated upstream and dashboard origins",
  () =>
    Effect.gen(function* () {
      for (const env of [
        { CONSOLE_EXECUTOR_URL: "http://127.0.0.1:8080" },
        { CONSOLE_EXECUTOR_URL: `${origin}/api` },
        { CONSOLE_EXECUTOR_URL: `${origin}?extra` },
        { CONSOLE_EXECUTOR_URL: `${origin}/#fragment` },
        {
          CONSOLE_EXECUTOR_URL: "http://user:private@executor.agents.svc:8080",
        },
        ...[
          `http://executor.${executorFixtureTailnet}`,
          executorFixtureDashboard.replace("synthetic", "other"),
          `${executorFixtureDashboard}/redirect`,
        ].map((url) => ({ CONSOLE_EXECUTOR_DASHBOARD_URL: url })),
        { CONSOLE_EXECUTOR_TOKEN: "" },
      ]) {
        const { calls, request } = yield* setup({ ...config, ...env });
        const result = yield* request();
        expect(yield* Effect.promise(() => result.json())).toEqual(
          emptyFailure
        );
        expect(calls()).toEqual([]);
      }
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect(
  "keeps successful empty inventory, marks it stale on failure, and discards it after an org change",
  () =>
    Effect.gen(function* () {
      let phase: "empty" | "outage" | "wrong-org" = "empty";
      const { calls, request } = yield* setup(config, (path) => {
        if (path === `${orgPath}/apps`) {
          return Response.json([]);
        }
        if (path === `${orgPath}/inventory`) {
          return phase === "empty"
            ? Response.json({ accounts: [], appLinks: [], apps: [], links: [] })
            : Response.json({ reason: executorFixtureError }, { status: 503 });
        }
        return phase === "wrong-org"
          ? Response.json({ ...fixtures.context, organization: "org_work" })
          : undefined;
      });
      const read = Effect.flatMap(request(), (result) =>
        Effect.promise(() => result.json())
      );
      const ready = { ...executorFixtureHealth, integrations: [] };
      expect(yield* read).toEqual(ready);
      phase = "outage";
      expect(yield* read).toEqual({ ...ready, state: "stale" });
      phase = "wrong-org";
      expect(yield* read).toEqual(emptyFailure);
      expect(calls()).toEqual([...paths, ...paths, contextPath]);
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect(
  "does not echo malformed or oversized inventory content or a thrown upstream error",
  () =>
    Effect.gen(function* () {
      const logs = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.restoreAllMocks()));
      for (const reply of [
        () => Response.json({ apps: executorFixtureSecret }),
        () => new Response(executorFixtureSecret.repeat(100_000)),
        () => Promise.reject(new Error(executorFixtureError)),
      ]) {
        const { request } = yield* setup(config, (path) =>
          path.endsWith("/inventory") ? reply() : undefined
        );
        const result = yield* request();
        expect(yield* Effect.promise(() => result.json())).toEqual(
          emptyFailure
        );
      }
      for (const spy of logs) {
        expect(spy).not.toHaveBeenCalled();
      }
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

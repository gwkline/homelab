import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { personalApi } from "@homelab/api/personal";
import {
  Clock,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Logger,
  Schema,
} from "effect";
import { HttpRouter } from "effect/http";
import { expect, vi } from "vitest";

import { personalRoutes } from "../../server/src/personal/personal-route.ts";
import type { PersonalStore } from "../../server/src/personal/personal-store.ts";

export const sentinel = "SENTINEL_SECRET_PAYLOAD_987";
export const owner = "owner@example.test";
export const other = "other@example.test";
const origin = "https://console.example.test";
export const itemPath = (id: string) =>
  personalApi.item.replace(":id", encodeURIComponent(id));
export const fixtureItem = {
  dueDate: "2028-04-20",
  kind: "decision",
  sourceScope: "manual",
  status: "waiting",
  title: "Choose a synthetic reading lamp",
};
export const enabled = {
  CONSOLE_PERSONAL_ENABLED: "true",
  CONSOLE_PERSONAL_OWNER: "owner",
};

export const fileSettings = (file: string) => ({
  ...enabled,
  CONSOLE_PERSONAL_STORAGE_MODE: "file",
  CONSOLE_PERSONAL_STORE_PATH: file,
});

export const temporaryDirectory = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "console-personal-"))),
  (directory) =>
    Effect.sync(() => rmSync(directory, { force: true, recursive: true }))
);

export const app = (
  config: Readonly<Record<string, string>> = {},
  store?: PersonalStore
) => personalApp(personalRoutes(store), config);

export const personalApp = (
  routes: ReturnType<typeof personalRoutes>,
  config: Readonly<Record<string, string>> = {}
) =>
  Effect.gen(function* () {
    const authDir = yield* temporaryDirectory;
    writeFileSync(
      path.join(authDir, "users"),
      `owner=${owner}\nother=${other}\n`
    );
    const env = ConfigProvider.fromEnvRecord({
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      ...config,
    });
    const observedLogs = vi.fn();
    const logger = Logger.make(observedLogs);
    const clock = yield* Clock.Clock;
    const context = Context.make(Clock.Clock, clock).pipe(
      Context.add(Logger.CurrentLoggers, new Set([logger]))
    );
    const handler = HttpRouter.toWebHandler(
      routes.pipe(
        HttpRouter.provideRequest(NodeFileSystem.layer),
        Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
      )
    );
    yield* Effect.addFinalizer(() => Effect.promise(handler.dispose));
    const send = (
      route: string,
      init: RequestInit = {},
      login: string | null = owner,
      site = "same-origin"
    ) => {
      const headers = new Headers(init.headers);
      headers.set("host", new URL(origin).host);
      headers.set("sec-fetch-site", site);
      if (login !== null) {
        headers.set("tailscale-user-login", login);
      }
      return handler.handler(
        new Request(`${origin}${route}`, { ...init, headers }),
        context
      );
    };
    const request = (...args: Parameters<typeof send>) =>
      Effect.gen(function* () {
        const response = yield* Effect.promise(() => send(...args));
        expect(response.headers.get("cache-control")).toBe("no-store, private");
        expect(response.headers.get("pragma")).toBe("no-cache");
        expect(response.headers.get("vary")).toBe(
          "cookie, authorization, tailscale-user-login"
        );
        return response;
      });
    return { observedLogs, request, send };
  });

export const json = (method: "POST" | "PATCH", body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { "content-type": "application/json" },
  method,
});

export const read = <S extends Schema.Top>(response: Response, schema: S) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema))
  );

export const expectProblem = (
  response: Response,
  status: number,
  state: string
) =>
  Effect.gen(function* () {
    expect(response.status).toBe(status);
    const body = yield* Effect.promise(() => response.text());
    expect(body).not.toContain(sentinel);
    const problem = yield* Schema.decodeEffect(
      Schema.fromJsonString(Schema.Unknown)
    )(body);
    expect(problem).toMatchObject({
      reason: expect.any(String),
      state,
    });
  });

export const spyStore = () => ({
  create: vi.fn(() => Effect.die(new Error(sentinel))),
  lifetime: "ephemeral-memory" as const,
  lifetimeNotice: "Synthetic test store.",
  list: vi.fn(() => Effect.die(new Error(sentinel))),
  update: vi.fn(() => Effect.die(new Error(sentinel))),
});

export const expectOwnerGate = Effect.fnUntraced(function* (
  open: (
    settings?: Readonly<Record<string, string>>
  ) => ReturnType<typeof personalApp>,
  feature: "tasks" | "tracker",
  operations: readonly (readonly [string, RequestInit])[]
) {
  const directory = yield* temporaryDirectory;
  const file = path.join(directory, "desk.json");
  const disabled = yield* open({
    ...fileSettings(file),
    CONSOLE_PERSONAL_ENABLED: "false",
  });
  const unconfigured = yield* open(fileSettings(""));
  const defaults = yield* open();
  const configured = yield* open(fileSettings(file));
  for (const [route, init] of operations) {
    for (const unavailable of [disabled, unconfigured, defaults]) {
      yield* expectProblem(
        yield* unavailable.request(route, init),
        503,
        "unavailable"
      );
    }
    for (const login of [other, null]) {
      yield* expectProblem(
        yield* configured.request(route, init, login),
        403,
        "unavailable"
      );
    }
    yield* expectProblem(
      yield* configured.request(route, init, owner, "cross-site"),
      403,
      "unavailable"
    );
  }
  expect(existsSync(`${file}.${feature}.json`)).toBe(false);
  expect(configured.observedLogs).not.toHaveBeenCalled();
});

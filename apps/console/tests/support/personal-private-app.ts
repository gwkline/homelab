import path from "node:path";

import { createSyntheticPersonalIndex } from "@homelab/domain/personal-knowledge";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { expect } from "vitest";

import {
  makePersonalKnowledgeRoutes,
  personalKnowledgeRoutes,
} from "../../server/src/personal/knowledge-route.ts";
import {
  makeInMemoryOutboxStore,
  makeReminderDeliveryEngine,
} from "../../server/src/personal/reminder-delivery.ts";
import { makePersonalReminderInboxRoutes } from "../../server/src/personal/reminder-inbox-route.ts";

const owner = "owner@example.invalid";
export const origin = "https://console.example.invalid";
export const statusPath = "/api/personal/knowledge/status";
export const searchPath = "/api/personal/knowledge/search";
export const inboxPath = "/api/personal-reminders/inbox";
export const eligibility = {
  ownerId: "owner",
  scope: "manual",
  sourceId: "fixture-notes",
};
export const note = "Apricot orchard in the synthetic fixture.";
export const initialTime = "2026-12-20T00:00:00.000Z";
export const eventKey = "fixture event";
const enabled = {
  CONSOLE_PERSONAL_KNOWLEDGE_ENABLED: "true",
  CONSOLE_PERSONAL_REMINDERS_ENABLED: "true",
};

export const setup = Effect.fnUntraced(function* ({
  config = enabled,
  scope = eligibility.scope,
  seed = true,
  login = owner,
  useDefaultIndex = false,
}: {
  readonly config?: Readonly<Record<string, string>>;
  readonly login?: string;
  readonly scope?: string;
  readonly seed?: boolean;
  readonly useDefaultIndex?: boolean;
} = {}) {
  let now = new Date(initialTime).getTime();
  const log: unknown[] = [];
  const capture = (message: string, fields: unknown) =>
    log.push({ fields, message });
  const index = createSyntheticPersonalIndex({
    ...eligibility,
    logger: { info: capture, warn: capture },
    now: () => now,
    staleThresholdMs: 1000,
  });
  const engine = makeReminderDeliveryEngine({
    policy: { maxPrimaryAttempts: 0, optedIn: true, receiptTimeoutMs: 0 },
    primary: () => "unknown",
    store: makeInMemoryOutboxStore(),
  });
  if (seed) {
    index.fixture.append({
      changes: [
        {
          content: note,
          kind: "upsert",
          recordId: "record-a",
          versionId: "version-b",
        },
      ],
      revision: "revision-c",
    });
    engine.enqueue({ eventKey, expiresAtMs: 100, opaqueRef: "fixture-ref" }, 0);
    engine.step(eventKey, 1);
  }
  index.sync(eligibility);

  const authDir = "fixture-personal-auth";
  const filesystem = FileSystem.layerNoop({
    readFileString: (file) =>
      file === path.join(authDir, "users")
        ? Effect.succeed(`owner=${owner}\nother=other@example.invalid\n`)
        : FileSystem.makeNoop({}).readFileString(file),
  });
  const env = ConfigProvider.fromEnvRecord({
    CONSOLE_AUTH_DIR: authDir,
    CONSOLE_PERSONAL_OWNER: "owner",
    CONSOLE_TRUST_TAILNET_LOGIN: "true",
    ...config,
  });
  const routes = useDefaultIndex
    ? personalKnowledgeRoutes
    : makePersonalKnowledgeRoutes(index, { ...eligibility, scope });
  const app = HttpRouter.toWebHandler(
    Layer.merge(routes, makePersonalReminderInboxRoutes(engine)).pipe(
      HttpRouter.provideRequest(filesystem),
      Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
    ),
    { disableLogger: true }
  );
  yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
  const send = (url: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("sec-fetch-site", "same-origin");
    headers.set("tailscale-user-login", login);
    return app.handler(new Request(url, { ...init, headers }));
  };
  const fetch: typeof globalThis.fetch = (input, init) => {
    expect(init).toMatchObject({
      cache: "no-store",
      credentials: "same-origin",
    });
    return send(new URL(String(input)), init);
  };
  const request = (route: string, body?: string) =>
    Effect.promise(() =>
      send(
        new URL(route, origin),
        body === undefined
          ? undefined
          : {
              body,
              headers: { "content-type": "application/json" },
              method: "POST",
            }
      )
    );
  return {
    advance: (ms: number) => {
      now += ms;
    },
    fetch,
    index,
    log,
    request,
  };
});

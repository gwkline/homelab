import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { assert } from "vitest";

import { personalDeskRoutes } from "../server/src/personal/desk-route.ts";

const app = (config: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const authDir = mkdtempSync(path.join(tmpdir(), "personal-desk-"));
    writeFileSync(
      path.join(authDir, "users"),
      "owner=owner@example.invalid\nother=other@example.invalid\n"
    );
    const env = ConfigProvider.fromEnvRecord({
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      ...config,
    });
    const handler = HttpRouter.toWebHandler(
      personalDeskRoutes.pipe(
        Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
      ),
      { disableLogger: true }
    );
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => handler.dispose()).pipe(
        Effect.ensuring(
          Effect.sync(() => rmSync(authDir, { force: true, recursive: true }))
        )
      )
    );
    return (login: string | null, sameOrigin = true) => {
      const headers = new Headers({
        host: "console.example.invalid",
        "sec-fetch-site": sameOrigin ? "same-origin" : "cross-site",
      });
      if (login !== null) {
        headers.set("tailscale-user-login", login);
      }
      return Effect.promise(() =>
        handler.handler(
          new Request(
            "https://console.example.invalid/api/personal-desk/access",
            { headers }
          )
        )
      );
    };
  });

it.effect(
  "defaults to disabled and rejects unauthenticated and other owners",
  () =>
    Effect.gen(function* () {
      const disabled = yield* app({});
      assert.equal((yield* disabled("owner@example.invalid")).status, 403);
      const enabled = yield* app({ CONSOLE_PERSONAL_OWNER: "owner" });
      for (const login of [null, "other@example.invalid"]) {
        const response = yield* enabled(login);
        assert.equal(response.status, 403);
        assert.equal(
          response.headers.get("cache-control"),
          "no-store, private"
        );
      }
      assert.equal(
        (yield* enabled("owner@example.invalid", false)).status,
        403
      );
      const response = yield* enabled("owner@example.invalid");
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store, private");
      assert.deepEqual(yield* Effect.promise(() => response.json()), {
        state: "manual",
      });
    })
);

it.effect("rejects untrusted identity headers", () =>
  Effect.gen(function* () {
    const untrusted = yield* app({
      CONSOLE_PERSONAL_OWNER: "owner",
      CONSOLE_TRUST_TAILNET_LOGIN: "false",
    });
    assert.equal((yield* untrusted("owner@example.invalid")).status, 403);
  })
);

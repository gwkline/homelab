import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

import { photosRoutes } from "../../server/src/photos/immich-route.ts";
import type { ImmichLive } from "../../server/src/photos/immich-upstream.ts";

export const owner = "owner@example.invalid";
const tailnetLabel = "fixture";
export const tailnet = `${tailnetLabel}.ts.net`;
export const origin = `https://console.${tailnet}`;

// The real Photos routes as a fetch handler, with one owner and one other user.
export const photosApp = (
  immich: typeof ImmichLive,
  config: Readonly<Record<string, string>> = {}
) =>
  Effect.gen(function* () {
    const authDir = mkdtempSync(path.join(tmpdir(), "console-immich-"));
    writeFileSync(
      path.join(authDir, "users"),
      `owner=${owner}\nother=other@example.invalid\n`
    );
    const env = ConfigProvider.fromEnvRecord({
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_PHOTOS_OWNER: "owner",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      ...config,
    });
    const app = HttpRouter.toWebHandler(
      photosRoutes(immich).pipe(
        HttpRouter.provideRequest(NodeFileSystem.layer),
        Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
      ),
      { disableLogger: true }
    );
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => app.dispose()).pipe(
        Effect.ensuring(
          Effect.sync(() => rmSync(authDir, { force: true, recursive: true }))
        )
      )
    );
    const send = (
      route: string,
      init: RequestInit = {},
      login: string | null = owner
    ) => {
      const headers = new Headers(init.headers);
      headers.set("host", new URL(origin).host);
      headers.set("sec-fetch-site", "same-origin");
      if (login !== null) {
        headers.set("tailscale-user-login", login);
      }
      return app.handler(
        new Request(`${origin}${route}`, { ...init, headers })
      );
    };
    const request = (...args: Parameters<typeof send>) =>
      Effect.promise(() => send(...args));
    return { handler: app.handler, request, send };
  });

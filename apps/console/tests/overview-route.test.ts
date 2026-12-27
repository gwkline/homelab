import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { overviewEvidencePath } from "@homelab/api/overview";
import { VictoriaMetricsDown } from "@homelab/victoriametrics/fake";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { expect } from "vitest";

import { overviewEvidenceRoute } from "../server/src/overview-evidence.ts";
import { ReachabilityStoreLive } from "../server/src/reachability-store.ts";

it.effect("serves evidence only to a Console caller", () =>
  Effect.gen(function* () {
    const authDir = mkdtempSync(path.join(tmpdir(), "console-overview-auth-"));
    writeFileSync(path.join(authDir, "tokens"), "agent=test-token\n");
    const env = ConfigProvider.fromEnvRecord({ CONSOLE_AUTH_DIR: authDir });
    const app = HttpRouter.toWebHandler(
      overviewEvidenceRoute(ReachabilityStoreLive).pipe(
        Layer.provide(VictoriaMetricsDown),
        Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
      )
    );
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => app.dispose()).pipe(
        Effect.ensuring(
          Effect.sync(() => rmSync(authDir, { force: true, recursive: true }))
        )
      )
    );
    const status = (headers: Record<string, string>) =>
      Effect.promise(() =>
        app.handler(
          new Request(`https://console.example.test${overviewEvidencePath}`, {
            headers,
          })
        )
      ).pipe(Effect.map((response) => response.status));
    expect(yield* status({})).toBe(403);
    expect(yield* status({ authorization: "Bearer unknown" })).toBe(403);
    expect(yield* status({ "tailscale-user-login": "a@example.test" })).toBe(
      403
    );
    expect(yield* status({ authorization: "Bearer test-token" })).not.toBe(403);
  })
);

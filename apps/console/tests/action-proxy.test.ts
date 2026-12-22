import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigProvider, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { assert, it } from "vitest";

import { actionProxy } from "../server/src/action-proxy.ts";

it("rejects an oversized streaming action body without reading to EOF", async () => {
  const authDir = mkdtempSync(path.join(tmpdir(), "console-action-auth-"));
  writeFileSync(
    path.join(authDir, "users"),
    "operator=operator@example.test\n"
  );
  const env = ConfigProvider.fromEnvRecord({
    CONSOLE_ACTION_EXECUTOR: "http://127.0.0.1:1",
    CONSOLE_AUTH_DIR: authDir,
    CONSOLE_TRUST_TAILNET_LOGIN: "true",
  });
  const app = HttpRouter.toWebHandler(
    actionProxy.pipe(
      Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
    )
  );
  let pulled = 0;
  const options = {
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled === 8) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(4096));
      },
    }),
    duplex: "half",
    headers: {
      "sec-fetch-site": "same-origin",
      "tailscale-user-login": "operator@example.test",
    },
    method: "POST",
  };
  try {
    const response = await app.handler(
      new Request("https://console.example.test/rpc/actions", options)
    );
    assert.equal(response.status, 413);
    assert.isBelow(pulled, 8);
  } finally {
    await app.dispose();
    rmSync(authDir, { force: true, recursive: true });
  }
});

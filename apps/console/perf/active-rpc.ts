// Verify SIGTERM while the production browser holds an authenticated RPC stream.
import { Deferred, Effect, Fiber } from "effect";

import { browser } from "./browser.ts";
import { failPerf, PerfError, tryPerfPromise } from "./errors.ts";
import { boot } from "./production-lifecycle.ts";

const LOGIN = "perf@local";

export const shutdownWithRpcOpen = Effect.gen(function* shutdownProgram() {
  const instance = yield* boot();
  const chrome = yield* browser;
  const context = yield* tryPerfPromise(() =>
    chrome.newContext({
      extraHTTPHeaders: { "tailscale-user-login": LOGIN },
    })
  );
  const page = yield* tryPerfPromise(() => context.newPage());
  const cdp = yield* tryPerfPromise(() => context.newCDPSession(page));
  yield* tryPerfPromise(() => cdp.send("Network.enable"));
  const rpcIds = new Set<string>();
  const opened = yield* Deferred.make<boolean, PerfError>();
  cdp.on("Network.webSocketCreated", ({ requestId, url }) => {
    if (url.endsWith("/rpc")) {
      rpcIds.add(requestId);
    }
  });
  cdp.on("Network.webSocketHandshakeResponseReceived", (event) => {
    if (!rpcIds.has(event.requestId)) {
      return;
    }
    Deferred.doneUnsafe(
      opened,
      event.response.status === 101
        ? Effect.succeed(true)
        : Effect.fail(
            new PerfError({
              message: `RPC WebSocket handshake status ${event.response.status}`,
            })
          )
    );
  });
  const handshake = yield* Deferred.await(opened).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => failPerf("RPC WebSocket did not open"),
    }),
    Effect.forkScoped
  );
  yield* tryPerfPromise(() =>
    page.goto(`http://127.0.0.1:${instance.port}/machines`)
  );
  yield* Fiber.join(handshake);
  yield* tryPerfPromise(() =>
    page.locator(".machines-summary").waitFor({ state: "visible" })
  );
  const started = performance.now();
  const status = yield* instance.server.stop("12 seconds");
  const elapsedMs = performance.now() - started;
  if (status._tag === "Signaled" && status.signal === "SIGKILL") {
    return yield* failPerf(
      "server failed to exit with an authenticated RPC stream open within 12,000 ms; SIGKILL cleanup followed"
    );
  }
  yield* tryPerfPromise(() => cdp.detach());
  return { elapsedMs, status };
}).pipe(Effect.scoped);

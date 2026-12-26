import { request } from "node:http";
import { createServer } from "node:net";
// Required production configuration fails before a listener is opened;
// an absent optional user allowlist keeps static access and denies RPC.
import { inspect } from "node:util";

import { Console, Effect, FileSystem } from "effect";
import { HttpClient } from "effect/http";

import { spawnProductionServer } from "./child-process.ts";
import { failPerf, PerfError } from "./errors.ts";
import { boot, productionEnv } from "./production-lifecycle.ts";

const listenOn = (port: number) =>
  Effect.callback<number, PerfError>((resume) => {
    const server = createServer();
    server.once("error", (error) =>
      resume(Effect.fail(new PerfError({ message: error.message })))
    );
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resume(
          address === null || typeof address === "string"
            ? failPerf("no TCP port allocated")
            : Effect.succeed(address.port)
        )
      );
    });
  });

const expectEarlyFailure = Effect.fnUntraced(function* expectEarlyFailure(
  name: string,
  env: Record<string, string>,
  port: number
) {
  const server = yield* spawnProductionServer(yield* productionEnv(env));
  const status = yield* server.exitStatus.pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => failPerf(`${name}: production process did not exit`),
    })
  );
  const output = yield* server.closedOutput;
  if (status._tag !== "Exited" || status.code === 0) {
    return yield* failPerf(
      `${name}: expected stable nonzero exit, got ${inspect(status)}; ${output}`
    );
  }
  if (/istening on http/u.test(output)) {
    return yield* failPerf(
      `${name}: emitted a listener announcement before failure; ${output}`
    );
  }
  yield* listenOn(port).pipe(
    Effect.catch(() =>
      failPerf(`${name}: a socket remains bound on 127.0.0.1:${port}`)
    )
  );
  yield* Console.log(
    `${name}: exit=${status.code}, no listener or bound socket`
  );
}, Effect.scoped);

const rpcUpgradeStatus = (port: number) =>
  Effect.callback<number, PerfError>((resume) => {
    const handshake = request(
      {
        headers: {
          connection: "Upgrade",
          origin: `http://127.0.0.1:${port}`,
          "sec-fetch-site": "same-origin",
          "sec-websocket-key": Buffer.from("synthetic console key").toString(
            "base64"
          ),
          "sec-websocket-version": "13",
          "tailscale-user-login": "not-allowlisted@local",
          upgrade: "websocket",
        },
        host: "127.0.0.1",
        method: "GET",
        path: "/rpc",
        port,
      },
      (response) => {
        response.resume();
        resume(Effect.succeed(response.statusCode ?? 0));
      }
    );
    handshake.once("upgrade", (response, socket) => {
      socket.destroy();
      resume(
        failPerf(
          `missing user allowlist unexpectedly upgraded RPC (${response.statusCode})`
        )
      );
    });
    handshake.once("error", (error) =>
      resume(Effect.fail(new PerfError({ message: error.message })))
    );
    handshake.end();
    return Effect.sync(() => handshake.destroy());
  });

// Empty or missing allowlist must leave the UI available while blocking RPC.
const expectClosedAllowlist = Effect.gen(function* expectClosedAllowlist() {
  const instance = yield* boot({ allowlist: false });
  const page = yield* HttpClient.get(
    `http://127.0.0.1:${instance.port}/machines`
  );
  const rpcStatus = yield* rpcUpgradeStatus(instance.port);
  if (page.status !== 200 || rpcStatus !== 403) {
    return yield* failPerf(
      `missing allowlist semantics changed: page=${page.status}, RPC=${rpcStatus}`
    );
  }
  yield* Console.log(
    "missing user allowlist: static page=200, WebSocket RPC=403"
  );
  yield* instance.close;
}).pipe(Effect.scoped);

export const verifyConfiguration = Effect.gen(
  function* verifyConfigurationProgram() {
    const fs = yield* FileSystem.FileSystem;
    const authDir = yield* fs.makeTempDirectoryScoped({
      prefix: "console-config-auth-",
    });
    const missingEndpointPort = yield* listenOn(0);
    yield* expectEarlyFailure(
      "missing required Kubernetes endpoint",
      {
        CONSOLE_AUTH_DIR: authDir,
        CONSOLE_PORT: String(missingEndpointPort),
      },
      missingEndpointPort
    );
    const malformedPort = yield* listenOn(0);
    yield* expectEarlyFailure(
      "malformed required listener port",
      { CONSOLE_AUTH_DIR: authDir, CONSOLE_PORT: "not-a-port" },
      malformedPort
    );
    yield* expectClosedAllowlist;
  }
).pipe(Effect.scoped);

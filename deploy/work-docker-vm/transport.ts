import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";
import { createServer } from "node:tls";
import type { TLSSocket, TlsOptions } from "node:tls";

import { Effect, FileSystem } from "effect";

import type { Config } from "./config.ts";
import type { HostError } from "./error.ts";
import { hostError } from "./error.ts";
import { QMP } from "./runtime.ts";

export const powerdown = (path = QMP) =>
  Effect.callback((resume: (effect: typeof Effect.void) => void) => {
    const client = createConnection(path);
    const lines = createInterface({ input: client });
    let stage = 0;
    let deadline: NodeJS.Timeout | undefined;
    const cleanup = () => {
      clearTimeout(deadline);
      client.destroy();
      lines.close();
    };
    const finish = () => {
      cleanup();
      resume(Effect.void);
    };
    lines.on("error", finish);
    client.on("error", finish);
    client.on("close", finish);
    client.setTimeout(3000, () => {
      if (stage < 2) {
        finish();
      }
    });
    lines.on("line", () => {
      if (stage === 0) {
        client.write('{"execute":"qmp_capabilities"}\n');
      } else if (stage === 1) {
        client.write('{"execute":"system_powerdown"}\n');
        deadline = setTimeout(finish, 18_000);
      }
      stage += 1;
    });
    return Effect.sync(cleanup);
  });

const serverConnection = (client: TLSSocket, ports: Config["ports"]) => {
  let backend: Socket | undefined;
  let ending = false;
  let timer: NodeJS.Timeout;
  const close = () => {
    clearTimeout(timer);
    backend?.destroy();
    client.destroy();
  };
  const onClose = () => {
    if (!ending) {
      close();
    }
  };
  timer = setTimeout(close, 5000);
  client.on("error", close);
  client.once("close", onClose);
  const select = () => {
    const header: Buffer | null = client.read(2);
    if (header?.length !== 2) {
      return;
    }
    clearTimeout(timer);
    client.removeListener("readable", select);
    client.removeListener("end", close);
    const port = String(header.readUInt16BE());
    const bridge = Object.hasOwn(ports, port) ? ports[port] : undefined;
    if (bridge === undefined) {
      close();
      return;
    }
    const upstream = createConnection({ host: "127.0.0.1", port: bridge });
    backend = upstream;
    timer = setTimeout(close, 5000);
    upstream.on("error", close);
    upstream.once("close", onClose);
    upstream.once("connect", () => {
      clearTimeout(timer);
      const end = () => {
        if (ending) {
          return;
        }
        ending = true;
        upstream.unpipe(client);
        client.unpipe(upstream);
        upstream.destroySoon();
        client.destroySoon();
      };
      upstream.once("end", end);
      client.once("end", end);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  };
  client.on("readable", select);
  client.once("end", close);
};

export const relayServer = (
  options: Pick<TlsOptions, "ca" | "cert" | "key">,
  ports: Config["ports"]
) =>
  createServer(
    {
      ...options,
      handshakeTimeout: 5000,
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      requestCert: true,
    },
    (client) => serverConnection(client, ports)
  );

export const proxy = Effect.fnUntraced(function* proxy(config: Config) {
  const fs = yield* FileSystem.FileSystem;
  const ca = Buffer.from(yield* fs.readFile(config.server_ca));
  const cert = Buffer.from(yield* fs.readFile(config.server_cert));
  const key = Buffer.from(yield* fs.readFile(config.server_key));
  return yield* Effect.scoped(
    Effect.gen(function* serveRelay() {
      const server = yield* Effect.try({
        catch: (cause) => hostError("invalid relay TLS configuration", cause),
        try: () => relayServer({ ca, cert, key }, config.ports),
      });
      const sockets = new Set<Socket>();
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const socket of sockets) {
            socket.destroy();
          }
          server.close();
        })
      );
      return yield* Effect.callback<never, HostError>((resume) => {
        server.on("error", (cause) =>
          resume(Effect.fail(hostError("relay listener failed", cause)))
        );
        server.listen(2377, config.address);
      });
    })
  );
});

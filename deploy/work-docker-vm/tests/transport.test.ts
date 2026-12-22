// @effect-diagnostics asyncFunction:off
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { createInterface } from "node:readline";
import { connect } from "node:tls";
import type { ConnectionOptions, Server as TlsServer } from "node:tls";

import { Effect } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";

import { powerdown, relayServer } from "../transport.ts";

let root: string;
let address: number;
let relay: TlsServer;
let backendCalls = 0;
const servers: Server[] = [];
const host = "127.0.0.1";
const { join } = nodePath;

const listen = async (server: Server) => {
  servers.push(server);
  server.listen(0, host);
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("missing TCP address");
  }
  return addr.port;
};

const load = (file: string) => readFile(join(root, file));
const identity = async (name: string) => ({
  cert: await load(`${name}.pem`),
  key: await load(`${name}.key`),
});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "work-docker-relay-"));
  const openssl = (...args: string[]) =>
    execFileSync("openssl", args, { cwd: root, stdio: "ignore" });
  openssl(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "1",
    "-subj",
    "/CN=fixture-ca",
    "-addext",
    "keyUsage=critical,keyCertSign"
  );
  for (const [name, eku] of [
    ["server", "serverAuth"],
    ["client", "clientAuth"],
  ]) {
    openssl(
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.csr`,
      "-subj",
      `/CN=${name}`
    );
    const extensions = `${name}.ext`;
    await writeFile(
      join(root, extensions),
      `extendedKeyUsage=${eku}\nsubjectAltName=IP:${host}\n`
    );
    openssl(
      "x509",
      "-req",
      "-in",
      `${name}.csr`,
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      `${name}.pem`,
      "-days",
      "1",
      "-extfile",
      extensions
    );
  }
  const backend = await listen(
    createServer((socket) => {
      backendCalls += 1;
      socket.once("data", (data) => {
        socket.end(data);
      });
    })
  );
  relay = relayServer(
    { ca: await load("ca.pem"), ...(await identity("server")) },
    { "18080": backend }
  );
  address = await listen(relay);
});

afterAll(async () => {
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    )
  );
  await rm(root, { force: true, recursive: true });
});

const request = async (
  port: number,
  options?: ConnectionOptions,
  fragmented = false
) => {
  const ca = await load("ca.pem");
  return new Promise<string>((resolve, reject) => {
    const client = connect({ ...options, ca, host, port: address });
    const chunks: Buffer[] = [];
    client.setTimeout(3000, () => {
      client.destroy(new Error("fixture timeout"));
    });
    client.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code?.startsWith("ERR_SSL") || error.code === "ECONNRESET") {
        resolve("");
      } else {
        reject(error);
      }
    });
    client.on("data", (chunk: Buffer) => chunks.push(chunk));
    client.on("close", () => resolve(Buffer.concat(chunks).toString()));
    client.on("secureConnect", () => {
      const header = Buffer.alloc(2);
      header.writeUInt16BE(port);
      const body = Buffer.from("real-tls-relay");
      if (fragmented) {
        client.write(header.subarray(0, 1), () => {
          client.write(Buffer.concat([header.subarray(1), body]));
        });
      } else {
        client.write(Buffer.concat([header, body]));
      }
    });
  });
};

it("relays real mTLS only to an authenticated, configured service port", async () => {
  const client = await identity("client");
  expect(await request(18_080, client, true)).toBe("real-tls-relay");
  expect(backendCalls).toBe(1);
  expect(await request(22, client)).toBe("");
  expect(backendCalls).toBe(1);
});

it("rejects missing client certificates and server-only EKU before reaching the backend", async () => {
  const before = backendCalls;
  expect(await request(18_080)).toBe("");
  expect(await request(18_080, await identity("server"))).toBe("");
  expect(backendCalls).toBe(before);
});

it("flushes pending TLS writes after the guest closes", async () => {
  relay.prependOnceListener("secureConnection", (socket) => {
    const write = socket._write.bind(socket);
    socket._write = (chunk: unknown, encoding, callback) => {
      setTimeout(() => write(chunk, encoding, callback), 100);
    };
  });
  expect(await request(18_080, await identity("client"))).toBe(
    "real-tls-relay"
  );
});

it("closes the guest connection when the client cancels before the guest response", async () => {
  const requestReceived = Promise.withResolvers<null>();
  const guestClosed = Promise.withResolvers<null>();
  let guestSocket: Socket | undefined;
  const backend = await listen(
    createServer({ allowHalfOpen: true }, (socket) => {
      guestSocket = socket;
      socket.once("data", () => requestReceived.resolve(null));
      socket.once("end", () => socket.end(Buffer.alloc(16 * 1024 * 1024)));
      socket.on("error", () => {});
      socket.once("close", () => guestClosed.resolve(null));
    })
  );
  const port = await listen(
    relayServer(
      { ca: await load("ca.pem"), ...(await identity("server")) },
      { "18080": backend }
    )
  );
  const client = connect({
    ...(await identity("client")),
    ca: await load("ca.pem"),
    host,
    port,
  });
  try {
    await once(client, "secureConnect");
    const headerAndBody = Buffer.alloc(3);
    headerAndBody.writeUInt16BE(18_080);
    client.write(headerAndBody);
    await requestReceived.promise;
    client.end();
    await Effect.runPromise(
      Effect.promise(() => guestClosed.promise).pipe(Effect.timeout("1 second"))
    );
  } finally {
    client.destroy();
    guestSocket?.destroy();
  }
});

it("sends only QMP capabilities and ACPI powerdown, in order, on the Unix socket", async () => {
  const path = join(root, "qmp.sock");
  const commands: string[] = [];
  const server = createServer((socket) => {
    const lines = createInterface({ input: socket });
    socket.write('{"QMP":{}}\n');
    lines.on("line", (line) => {
      commands.push(line);
      if (commands.length === 1) {
        socket.write('{"return":{}}\n');
      } else {
        socket.end();
      }
    });
  });
  servers.push(server);
  server.listen(path);
  await once(server, "listening");
  await Effect.runPromise(powerdown(path));
  expect(commands).toEqual([
    '{"execute":"qmp_capabilities"}',
    '{"execute":"system_powerdown"}',
  ]);
});

it.each(["missing", "stale"])(
  "treats a %s QMP socket as already shut down",
  async (state) => {
    const path = join(root, `qmp-${state}.sock`);
    if (state === "stale") {
      await writeFile(path, "");
    }
    await expect(Effect.runPromise(powerdown(path))).resolves.toBeUndefined();
  }
);

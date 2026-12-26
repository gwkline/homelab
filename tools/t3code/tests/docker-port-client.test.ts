// @effect-diagnostics asyncFunction:off
import { execFileSync, spawn } from "node:child_process";
import { on, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:tls";
import { createServer as createTlsServer } from "node:tls";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

const loopback = "127.0.0.1";
const guestPort = 2377;
const wrapper = fileURLToPath(
  new URL("../docker-port-client.mjs", import.meta.url)
);
const sockets = new Set<Socket>();
let directory: string;

const openssl = (...args: string[]) =>
  execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });

const certificate = (
  name: string,
  issuer: string,
  usage: string,
  san: string,
  serial: string
) => {
  openssl(
    "req",
    "-new",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-subj",
    `/CN=${name}`,
    "-keyout",
    `${name}.key`,
    "-out",
    `${name}.csr`,
    "-addext",
    `extendedKeyUsage=${usage}`,
    "-addext",
    `subjectAltName=${san}`
  );
  openssl(
    "x509",
    "-req",
    "-in",
    `${name}.csr`,
    "-CA",
    `${issuer}.pem`,
    "-CAkey",
    `${issuer}.key`,
    "-set_serial",
    serial,
    "-days",
    "1",
    "-copy_extensions",
    "copy",
    "-out",
    `${name}.pem`
  );
};

const file = (name: string) => path.join(directory, name);

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "t3code-relay-test-"));
  for (const name of ["ca", "other-ca"]) {
    openssl(
      "req",
      "-new",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.pem`,
      "-addext",
      "basicConstraints=critical,CA:TRUE"
    );
  }
  certificate("cert", "ca", "clientAuth", "DNS:relay-test-client", "1");
  certificate("relay", "ca", "serverAuth", `IP:${loopback}`, "2");
  certificate(
    "wrong-name",
    "ca",
    "serverAuth",
    "DNS:not-the-relay.invalid",
    "3"
  );
  certificate("wrong-ca", "other-ca", "serverAuth", `IP:${loopback}`, "1");
  writeFileSync(file("key.pem"), readFileSync(file("cert.key")));
});

afterAll(() => rmSync(directory, { force: true, recursive: true }));

const closed = (socket: Socket) =>
  once(socket, "close", { signal: AbortSignal.timeout(3000) });

const track = (socket: Socket) => {
  sockets.add(socket);
  socket.on("error", () => socket.destroy());
  socket.once("close", () => sockets.delete(socket));
};

const connect = async (port: number, host = loopback) => {
  const socket = createConnection({ host, port });
  track(socket);
  await once(socket, "connect", { signal: AbortSignal.timeout(1000) });
  return socket;
};

const read = async (socket: Socket, length: number): Promise<Buffer> => {
  const signal = AbortSignal.timeout(3000);
  let received = Buffer.alloc(0);
  for await (const [chunk] of on(socket, "data", { signal })) {
    if (Buffer.isBuffer(chunk)) {
      received = Buffer.concat([received, chunk]);
      if (received.length >= length) {
        return received;
      }
    }
  }
  throw new Error("socket closed before receiving the complete message");
};

const reservePort = async () => {
  const server = createServer().listen(0, loopback);
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (!address || typeof address === "string") {
    throw new Error("expected a TCP address");
  }
  return address.port;
};

const launch = (...args: string[]) => {
  const child = spawn(process.execPath, [wrapper, ...args], {
    env: {
      ...process.env,
      DOCKER_CERT_PATH: directory,
      DOCKER_VM_HOST: loopback,
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
    },
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 8000,
  });
  const exit = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { child, exit, output: () => output };
};

const withPeer = async (name: string, run: (peer: Server) => Promise<void>) => {
  const peer = createTlsServer({
    ca: readFileSync(file("ca.pem")),
    cert: readFileSync(file(`${name}.pem`)),
    key: readFileSync(file(`${name}.key`)),
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    requestCert: true,
  });
  const connections = new Set<Socket>();
  peer.on("connection", (socket) => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  peer.listen(guestPort, loopback);
  await once(peer, "listening");
  try {
    await run(peer);
  } finally {
    for (const socket of connections) {
      socket.destroy();
    }
    peer.close();
    await once(peer, "close");
  }
};

it("relays only on loopback, recovers across attempts, requires the configured CA and host, and stops on TERM", async () => {
  const port = await reservePort();
  writeFileSync(file("ports.json"), JSON.stringify([port]));
  const { child, exit } = launch();
  try {
    // Node's startup of the wrapper can outlast poll's 1s default on a busy runner.
    await expect
      .poll(
        async () => {
          try {
            const local = await connect(port);
            await closed(local);
            return "closed";
          } catch {
            return "not ready";
          }
        },
        { timeout: 5000 }
      )
      .toBe("closed");
    await expect(connect(port, "127.0.0.2")).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });

    for (const name of ["wrong-name", "wrong-ca"]) {
      await withPeer(name, async (peer) => {
        let accepted = false;
        peer.once("secureConnection", () => {
          accepted = true;
        });
        const local = await connect(port);
        await closed(local);
        expect(accepted).toBe(false);
      });
    }

    await withPeer("relay", async (peer) => {
      const accepted = once(peer, "secureConnection", {
        signal: AbortSignal.timeout(3000),
      });
      const local = await connect(port);
      local.write("request");
      const [upstream] = await accepted;
      expect(upstream.authorized).toBe(true);
      const request = await read(upstream, 9);
      expect(request.readUInt16BE()).toBe(port);
      expect(request.subarray(2).toString()).toBe("request");
      upstream.write("response");
      expect((await read(local, 8)).toString()).toBe("response");

      const active = closed(local);
      child.kill("SIGTERM");
      await expect(exit).resolves.toEqual([130, null]);
      await active;
      await expect(connect(port)).rejects.toMatchObject({
        code: "ECONNREFUSED",
      });
    });
  } finally {
    for (const socket of sockets) {
      socket.destroy();
    }
    child.kill("SIGKILL");
    await exit;
  }
}, 15_000);

it("does not listen or dial when the port list is empty", async () => {
  writeFileSync(file("ports.json"), "[]");
  await expect(launch().exit).resolves.toEqual([0, null]);
});

it.each([
  ["[2377]", "ports.json is not a valid bounded localhost port list", []],
  ["[]", "--port values must be unique", ["--port", "1024", "--port", "1024"]],
] as const)(
  "rejects invalid ports from %s or explicit arguments",
  async (ports, error, args) => {
    writeFileSync(file("ports.json"), ports);
    const { exit, output } = launch(...args);
    await expect(exit).resolves.toEqual([1, null]);
    expect(output()).toContain(error);
  }
);

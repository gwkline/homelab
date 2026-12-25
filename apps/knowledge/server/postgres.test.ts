import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket } from "node:tls";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert } from "vitest";

import { sqlLayer } from "./postgres.ts";

/** A self-signed certificate for localhost, which is also its own CA. */
const certificate = Effect.acquireRelease(
  Effect.sync(() => {
    const directory = mkdtempSync(path.join(tmpdir(), "knowledge-tls-"));
    const cert = path.join(directory, "cert.pem");
    const key = path.join(directory, "key.pem");
    execFileSync(
      "openssl",
      [
        ..."req -x509 -newkey rsa:2048 -nodes -days 1".split(" "),
        ..."-subj /CN=localhost -addext subjectAltName=DNS:localhost".split(
          " "
        ),
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" }
    );
    return { cert, directory, key };
  }),
  ({ directory }) =>
    Effect.sync(() => rmSync(directory, { force: true, recursive: true }))
);

/** Accepts Postgres TLS requests and counts the clients that trusted it. */
const tlsServer = (files: { cert: string; key: string }) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const requests = { count: 0 };
      const trusted = { count: 0 };
      const server = createServer((socket) => {
        socket.once("data", (packet) => {
          if (
            typeof packet === "string" ||
            packet.length !== 8 ||
            packet.readUInt32BE(4) !== 80_877_103
          ) {
            socket.destroy();
            return;
          }
          requests.count += 1;
          socket.write("S");
          const secure = new TLSSocket(socket, {
            cert: readFileSync(files.cert),
            isServer: true,
            key: readFileSync(files.key),
          });
          secure.on("error", () => secure.destroy());
          secure.once("data", () => {
            trusted.count += 1;
            secure.destroy();
          });
        });
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return { requests, server, trusted };
    }),
    ({ server }) => Effect.sync(() => server.close())
  );

const connect = (url: string) =>
  Effect.gen(function* attempt() {
    const layer = yield* sqlLayer({
      applicationName: "knowledge-test",
      max: 1,
      statementTimeoutMs: 1000,
      url,
    });
    yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql.unsafe("SELECT 1")),
      Effect.provide(layer),
      Effect.ignore
    );
  });

it.live("the CA named by sslrootcert verifies the server", () =>
  Effect.gen(function* verify() {
    const files = yield* certificate;
    const { server, trusted } = yield* tlsServer(files);
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const base = `postgresql://u:p@localhost:${address.port}/db?sslmode=verify-full`;
    yield* connect(base);
    assert.equal(trusted.count, 0);

    yield* connect(`${base}&sslrootcert=${encodeURIComponent(files.cert)}`);
    assert.isAbove(trusted.count, 0);
  })
);

it.live("URL ssl flags request TLS unless sslmode overrides them", () =>
  Effect.gen(function* verify() {
    const files = yield* certificate;
    const { requests, server } = yield* tlsServer(files);
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const base = `postgresql://u:p@localhost:${address.port}/db`;
    for (const query of ["ssl=false", "ssl=0", "ssl=true&sslmode=disable"]) {
      yield* connect(`${base}?${query}`);
      assert.equal(requests.count, 0, query);
    }
    for (const query of ["ssl=true", "ssl=1", "ssl=0&sslmode=verify-full"]) {
      const before = requests.count;
      yield* connect(`${base}?${query}`);
      assert.isAbove(requests.count, before, query);
    }
  })
);

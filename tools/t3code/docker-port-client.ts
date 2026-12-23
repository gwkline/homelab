import { isIP } from "node:net";
import path from "node:path";
import type { SecureContext } from "node:tls";
import { createSecureContext } from "node:tls";

// Work-only localhost TCP ports through the authenticated guest-service
// relay. The guest listens on 2377 behind mTLS; a connection's first two
// bytes choose the guest port, so the relay can only reach ports the guest
// has configured, never an arbitrary host or port.
//
// The wire contract (mTLS on 2377, big-endian port selector) is fixed by
// the host-side peer at deploy/work-docker-vm/transport.ts, not by this file.
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { Config, Data, Duration, Effect, FileSystem, Schema } from "effect";
import type * as Socket from "effect/socket/Socket";

// The relay's own address is the guest's authenticated service port.
const UPSTREAM_PORT = 2377;

// 127.0.0.1 only: the point of the relay is ordinary local clients talking
// to a guest port without exposing it off the pod.
const LISTEN_HOST = "127.0.0.1";

// Docker's and Kubernetes' own ports are never guest services, and letting
// one through would shadow the real API on the same localhost.
const RESERVED_PORTS = [2376, 2377, 3773, 6443] as const;
const FIRST_PORT = 1024;
const LAST_PORT = 65_535;

// The guest gates anything slower than this anyway; without our own bound a
// half-open TCP connection would hold a relay handler forever.
const HANDSHAKE_TIMEOUT = Duration.seconds(5);
const CONNECT_TIMEOUT = Duration.seconds(7);

const isReserved = (port: number): boolean =>
  RESERVED_PORTS.some((reserved) => reserved === port);

// A port is only ever a number in the transport's usable range. Out of
// range, non-integer or reserved is a decode issue, never a value to clamp
// into plausibility.
const Port = Schema.Int.check(
  Schema.isBetween({ maximum: LAST_PORT, minimum: FIRST_PORT }),
  Schema.makeFilter((port: number) => !isReserved(port), {
    expected: "a port outside the reserved Docker and Kubernetes set",
  })
);
type PortValue = typeof Port.Type;

// Python's argparse parses each --port with int(), so the command line is
// decoded from the same bounded shape as the file.
const PortFromString = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ maximum: LAST_PORT, minimum: FIRST_PORT }),
  Schema.makeFilter((port: number) => !isReserved(port), {
    expected: "a port outside the reserved Docker and Kubernetes set",
  })
);

// ports.json is a list of unique guest ports. Uniqueness matters because two
// listeners cannot share a localhost port.
const Ports = Schema.UniqueArray(Port);
type PortsValue = typeof Ports.Type;

export const ErrorKind = Schema.Literals(["config", "decode", "listen"]);
type ErrorKindValue = typeof ErrorKind.Type;

// Config and decode trouble can stop the relay before it serves anything;
// a single connection's transport failure is expected guest pressure and
// never reaches the caller (see relay below).
export class DockerPortClientError extends Data.TaggedError(
  "DockerPortClientError"
)<{
  readonly kind: ErrorKindValue;
  readonly message: string;
}> {}

const fail = (kind: ErrorKindValue, message: string): DockerPortClientError =>
  new DockerPortClientError({ kind, message });

const decodePortsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Ports)
);

const decodePort = Schema.decodeUnknownEffect(PortFromString);

// The command line is the only override: when at least one --port is given
// the file is not consulted, which is what kept the old tool usable for a
// one-off port without editing ports.json.
const parsePortArgs = (
  argv: readonly string[]
): Effect.Effect<readonly PortValue[], DockerPortClientError> =>
  Effect.gen(function* parseCommandLine() {
    const ports: PortValue[] = [];
    let index = 0;
    while (index < argv.length) {
      const flag = argv[index];
      if (flag !== "--port") {
        return yield* fail("config", `unknown argument ${flag}`);
      }
      const raw = argv[index + 1];
      if (raw === undefined) {
        return yield* fail("config", "--port needs a value");
      }
      const port = yield* decodePort(raw).pipe(
        Effect.mapError(() => fail("config", `invalid --port ${raw}`))
      );
      ports.push(port);
      index += 2;
    }
    return yield* Schema.decodeEffect(Ports)(ports).pipe(
      Effect.mapError(() => fail("config", "--port values must be unique"))
    );
  });

interface Certs {
  readonly directory: string;
  readonly host: string;
}

const readSecureContext = (
  fs: FileSystem.FileSystem,
  certs: Certs
): Effect.Effect<SecureContext, DockerPortClientError> =>
  Effect.gen(function* readCertificateFiles() {
    const read = (name: string) =>
      fs
        .readFileString(path.join(certs.directory, name))
        .pipe(
          Effect.mapError(() =>
            fail("config", `cannot read ${name} from DOCKER_CERT_PATH`)
          )
        );
    const [ca, cert, key] = yield* Effect.all(
      [read("ca.pem"), read("cert.pem"), read("key.pem")],
      { concurrency: "unbounded" }
    );
    // An empty CA would otherwise select Node's default trust store.
    if ([ca, cert, key].some((pem) => pem.trim() === "")) {
      return yield* fail("config", "empty TLS credentials in DOCKER_CERT_PATH");
    }
    return yield* Effect.try({
      catch: () =>
        fail("config", "invalid TLS credentials in DOCKER_CERT_PATH"),
      try: () => createSecureContext({ ca, cert, key, minVersion: "TLSv1.2" }),
    });
  });

const readPortsFile = (
  fs: FileSystem.FileSystem,
  certs: Certs
): Effect.Effect<PortsValue, DockerPortClientError> =>
  fs.readFileString(path.join(certs.directory, "ports.json")).pipe(
    Effect.mapError(() =>
      fail("config", "cannot read ports.json from DOCKER_CERT_PATH")
    ),
    Effect.flatMap((text) =>
      decodePortsJson(text).pipe(
        Effect.mapError(() =>
          fail(
            "decode",
            "ports.json is not a valid bounded localhost port list"
          )
        )
      )
    )
  );

// The selector is the two-byte big-endian value the guest reads. Arithmetic
// rather than bitwise keeps the ordinary linter honest about what it is.
const header = (port: PortValue): Uint8Array =>
  new Uint8Array([Math.floor(port / 256), port % 256]);

// Copy in one direction until either side closes. A pull fails on the peer's
// close rather than returning empty, so the pump ends with a typed socket
// error; the caller races the two directions and stops both.
const pump = (
  reader: Socket.Reader,
  writer: Socket.Writer
): Effect.Effect<void, Socket.SocketError> =>
  Effect.gen(function* copyStream() {
    while (true) {
      const chunks = yield* reader.pull;
      yield* writer.writeAll(chunks);
    }
  });

const relay =
  (host: string, secureContext: SecureContext, port: PortValue) =>
  (local: Socket.Socket): Effect.Effect<void> =>
    Effect.gen(function* relayConnection() {
      const upstream = yield* NodeSocket.makeTls({
        host,
        openTimeout: HANDSHAKE_TIMEOUT,
        port: UPSTREAM_PORT,
        rejectUnauthorized: true,
        secureContext,
        ...(isIP(host) === 0 ? { servername: host } : {}),
      });
      yield* Effect.scoped(
        Effect.gen(function* pairSockets() {
          const localReader = yield* local.reader;
          const upstreamReader = yield* upstream.reader.pipe(
            Effect.timeoutOrElse({
              duration: CONNECT_TIMEOUT,
              orElse: () =>
                Effect.fail(fail("config", "guest relay timed out")),
            })
          );
          const upstreamWriter = yield* upstream.writer;
          yield* upstreamWriter.writeAll([header(port)]);
          const localWriter = yield* local.writer;
          // Whichever direction ends first tears the pair down; the old
          // asyncio code cancelled the other pump the same way.
          yield* Effect.raceFirst(
            pump(localReader, upstreamWriter),
            pump(upstreamReader, localWriter)
          );
        })
      );
    }).pipe(
      // Guest pressure (unreachable relay, closed peer) stops one local
      // connection and must not stop the interface or the other ports.
      Effect.ignore
    );

const serve = (
  host: string,
  secureContext: SecureContext,
  port: PortValue
): Effect.Effect<never, DockerPortClientError> =>
  Effect.scoped(
    Effect.gen(function* listenOnPort() {
      const server = yield* NodeSocketServer.make({
        host: LISTEN_HOST,
        port,
      });
      return yield* server.run(relay(host, secureContext, port));
    })
  ).pipe(
    Effect.mapError(() =>
      fail("listen", `cannot listen on ${LISTEN_HOST}:${port}`)
    )
  );

// The program reads configuration from the two environment variables the
// image sets, then listens on every port at once. An empty list is a valid
// configuration that serves nothing, matching the old tool.
export const run = (
  argv: readonly string[]
): Effect.Effect<void, DockerPortClientError, FileSystem.FileSystem> =>
  Effect.gen(function* runRelay() {
    const directory = yield* Config.String("DOCKER_CERT_PATH").pipe(
      Effect.mapError(() => fail("config", "DOCKER_CERT_PATH is not set"))
    );
    const host = yield* Config.String("DOCKER_VM_HOST").pipe(
      Effect.mapError(() => fail("config", "DOCKER_VM_HOST is not set"))
    );
    const certs: Certs = { directory, host };
    const fs = yield* FileSystem.FileSystem;
    const explicit = yield* parsePortArgs(argv);
    const ports =
      explicit.length > 0 ? explicit : yield* readPortsFile(fs, certs);
    const secureContext = yield* readSecureContext(fs, certs);
    yield* Effect.forEach(ports, (port) => serve(host, secureContext, port), {
      concurrency: "unbounded",
      discard: true,
    });
  });

// Exported for the characterisation tests: the bounded shapes are the whole
// contract the file's tests can assert without a live guest.
export { Port, Ports };

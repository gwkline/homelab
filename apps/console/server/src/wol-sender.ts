import { createHash, timingSafeEqual } from "node:crypto";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { isIPv4 } from "node:net";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { WakeTargetAlias } from "@homelab/api/actions";
import {
  ByteSize,
  Clock,
  Config,
  Effect,
  FileSystem,
  Layer,
  Schema,
} from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { WolMac } from "./wol-mac-decode.ts";
import { buildMagicPacket } from "./wol-magic-packet.ts";

class WolTransportError extends Schema.TaggedError<
  WolTransportError,
  { readonly brand: unique symbol }
>()("WolTransportError", {}) {}

interface WolTransport {
  readonly send: (
    packet: Uint8Array,
    address: string,
    port: number
  ) => Effect.Effect<void, WolTransportError>;
}

const udpTransport: WolTransport = {
  send: (packet, address, port) =>
    Effect.callback<null, WolTransportError>((resume) => {
      const socket = createSocket("udp4");
      let closed = false;
      const close = () => {
        if (!closed) {
          closed = true;
          socket.close();
        }
      };
      const finish = (failed: boolean) => {
        close();
        resume(
          failed ? Effect.fail(new WolTransportError()) : Effect.succeed(null)
        );
      };
      socket.on("error", () => finish(true));
      socket.bind(0, () => {
        // slop: dgram can throw synchronously inside the bind callback
        try {
          socket.setBroadcast(true);
          socket.send(packet, port, address, (error) => finish(error !== null));
        } catch {
          finish(true);
        }
      });
      return Effect.sync(close);
    }).pipe(Effect.asVoid),
};

const Target = Schema.Struct({
  alias: WakeTargetAlias,
  broadcast: Schema.String.check(Schema.makeFilter(isIPv4)),
  mac: WolMac,
});
const Targets = Schema.fromJsonString(Schema.NonEmptyArray(Target));
const AliasBody = Schema.Struct({ alias: WakeTargetAlias });
const aliasBody = Schema.decodeUnknownEffect(AliasBody, {
  onExcessProperty: "error",
});
const digest = (token: string) => createHash("sha256").update(token).digest();
const validToken = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^[!-~]+$/u))
);
const empty = (status: number) => HttpServerResponse.empty({ status });

export const createWolSenderHandler = (
  settings: {
    readonly readToken: Effect.Effect<string, unknown>;
    readonly targets: readonly (typeof Target.Type)[];
    readonly cooldownMs?: number;
  } | null,
  transport: WolTransport = udpTransport
) => {
  const targets = new Map(
    settings?.targets.map(({ alias, broadcast, mac }) => [
      alias,
      { broadcast, packet: buildMagicPacket(mac) },
    ])
  );
  const cooldown = settings?.cooldownMs ?? 60_000;
  const lastAttempt = new Map<string, number>();
  const sending = new Set<string>();
  return HttpRouter.use((router) =>
    Effect.all(
      [
        router.add("GET", "/healthz", () =>
          Effect.succeed(empty(settings === null ? 503 : 204))
        ),
        router.add("POST", "/wake", (request) =>
          Effect.gen(function* () {
            if (settings === null) {
              return empty(503);
            }
            if (
              request.headers.origin !== undefined ||
              request.headers["sec-fetch-site"] !== undefined
            ) {
              return empty(403);
            }
            const token = yield* settings.readToken.pipe(
              Effect.map((value) => validToken(value.trim())),
              Effect.mapError(() => empty(503))
            );
            if (token._tag === "None") {
              return empty(503);
            }
            const received =
              /^Bearer (?<token>[!-~]+)$/iu.exec(
                request.headers.authorization ?? ""
              )?.groups?.token ?? "";
            if (!timingSafeEqual(digest(received), digest(token.value))) {
              return empty(403);
            }
            const { alias } = yield* request.json.pipe(
              Effect.provideService(
                HttpServerRequest.MaxBodySize,
                ByteSize.kibibytes(1)
              ),
              Effect.timeout("3 seconds"),
              Effect.flatMap(aliasBody),
              Effect.mapError(() => empty(400))
            );
            const target = targets.get(alias);
            if (target === undefined) {
              return empty(404);
            }
            const now = yield* Clock.currentTimeMillis;
            if (
              sending.has(alias) ||
              now - (lastAttempt.get(alias) ?? -Infinity) < cooldown
            ) {
              return empty(429);
            }
            sending.add(alias);
            lastAttempt.set(alias, now);
            return yield* transport
              .send(target.packet, target.broadcast, 9)
              .pipe(
                Effect.timeout("2 seconds"),
                Effect.as(empty(204)),
                Effect.mapError(() => empty(503)),
                Effect.onExit(() =>
                  Effect.sync(() => {
                    sending.delete(alias);
                  })
                )
              );
          }).pipe(
            Effect.match({
              onFailure: (response) => response,
              onSuccess: (response) => response,
            })
          )
        ),
      ],
      { discard: true }
    )
  );
};

export const runWolSender = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* Effect.all({
    host: Config.String("CONSOLE_WOL_LISTEN_HOST"),
    targetsFile: Config.String("CONSOLE_WOL_TARGETS_FILE"),
    tokenFile: Config.String("CONSOLE_WOL_SENDER_TOKEN_FILE"),
  }).pipe(
    Effect.flatMap(({ host, targetsFile, tokenFile }) =>
      fs.readFileString(targetsFile).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Targets, { onExcessProperty: "error" })
        ),
        Effect.filterOrFail(
          (targets) =>
            isIPv4(host) &&
            host !== "0.0.0.0" &&
            new Set(targets.map(({ alias }) => alias)).size === targets.length,
          () => new WolTransportError()
        ),
        Effect.map((targets) => ({
          host,
          readToken: fs.readFileString(tokenFile),
          targets,
        }))
      )
    ),
    Effect.mapError(() => new WolTransportError())
  );
  return yield* Layer.launch(
    HttpRouter.serve(createWolSenderHandler(settings)).pipe(
      Layer.provide(
        NodeHttpServer.layerServer(
          () =>
            createServer({
              connectionsCheckingInterval: 1000,
              headersTimeout: 5000,
              requestTimeout: 5000,
            }),
          {
            host: settings.host,
            port: 8790,
          }
        )
      )
    )
  );
}).pipe(Effect.provide(NodeFileSystem.layer));

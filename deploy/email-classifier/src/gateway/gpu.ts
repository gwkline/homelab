import type { ClientRequest, IncomingMessage } from "node:http";
import { request } from "node:https";
import { isIPv4 } from "node:net";

import { Context, Data, Effect, Layer, Schema } from "effect";

const Peer = Schema.Struct({
  address: Schema.String.check(
    Schema.makeFilter(
      (address) =>
        isIPv4(address) &&
        /^100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./u.test(address)
    )
  ),
  hostname: Schema.String.check(
    Schema.makeFilter(
      (hostname) =>
        hostname.endsWith(".ts.net") && /^[A-Za-z0-9.-]+$/u.test(hostname)
    )
  ),
});

export type GpuPeer = typeof Peer.Type;

const Probability = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);
const GpuPrediction = Schema.Struct({
  device: Schema.Literal("cuda:0"),
  label: Schema.Literals(["respond", "archive", "mark-read"]),
  model_version: Schema.String,
  probabilities: Schema.StructWithRest(
    Schema.Struct({
      archive: Probability,
      "mark-read": Probability,
      respond: Probability,
    }),
    [Schema.Record(Schema.String, Probability)]
  ).check(
    Schema.isMaxProperties(3),
    Schema.makeFilter(
      (p) => Math.abs(p.archive + p["mark-read"] + p.respond - 1) <= 0.005
    )
  ),
});

const GpuResponse = Schema.fromJsonString(GpuPrediction);
const maxResponseBytes = 65_536;

const decodePeer = Schema.decodeUnknownEffect(Peer);
const decodeResponse = Schema.decodeUnknownEffect(GpuResponse);

class GpuError extends Data.TaggedError("GpuError")<{
  readonly errorName: string;
}> {}

const sanitizeError = (error: unknown): GpuError =>
  error instanceof GpuError
    ? error
    : new GpuError({
        errorName: error instanceof Error ? error.constructor.name : "Error",
      });

const post = (peer: GpuPeer, body: string) =>
  Effect.callback<string, GpuError>((resume, signal) => {
    let settled = false;
    let releaseResponse: (() => void) | undefined;
    const cleanup = () => {
      settled = true;
      releaseResponse?.();
    };
    const finish = (result: Effect.Effect<string, GpuError>) => {
      if (!settled) {
        cleanup();
        resume(result);
      }
    };
    const fail = (error: unknown) => finish(Effect.fail(sanitizeError(error)));

    const readResponse = (response: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const onData = (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxResponseBytes) {
          fail(new Error("GPU response exceeded the byte limit"));
        } else {
          chunks.push(chunk);
        }
      };
      const onEnd = () =>
        finish(
          Effect.try({
            catch: sanitizeError,
            try: () =>
              new TextDecoder("utf-8", { fatal: true }).decode(
                Buffer.concat(chunks, size)
              ),
          })
        );
      releaseResponse = () => {
        response.off("data", onData);
        response.off("end", onEnd);
        response.destroy();
      };
      response.once("error", fail);
      response.once("close", () => {
        response.off("error", fail);
        fail(new Error("GPU response closed before completion"));
      });
      if (settled) {
        releaseResponse();
      } else if (response.statusCode === 200) {
        response.once("end", onEnd);
        response.on("data", onData);
      } else {
        fail(new Error("GPU response was not HTTP 200"));
      }
    };

    let req: ClientRequest | undefined;
    try {
      req = request(
        {
          agent: false,
          headers: {
            "Content-Length": Buffer.byteLength(body),
            "Content-Type": "application/json",
            Host: `${peer.hostname}:8443`,
          },
          host: peer.address,
          method: "POST",
          path: "/predict",
          port: 8443,
          rejectUnauthorized: true,
          servername: peer.hostname,
          signal,
        },
        readResponse
      );
      req.once("error", fail);
      req.once("close", () => req?.off("error", fail));
      req.end(body);
    } catch (error) {
      req?.destroy();
      fail(error);
    }
    return Effect.sync(cleanup);
  });

const predictGpu = Effect.fnUntraced(function* predictGpu(
  configured: GpuPeer,
  body: string,
  version: string
) {
  const peer = yield* decodePeer(configured);
  const raw = yield* post(peer, body).pipe(Effect.timeout("3 seconds"));
  const result = yield* decodeResponse(raw);
  if (result.model_version !== version) {
    return yield* new GpuError({ errorName: "ModelMismatchError" });
  }
  return result;
}, Effect.mapError(sanitizeError));

export const GpuClassifier = Context.Service<{
  readonly predict: (
    peer: GpuPeer,
    body: string,
    version: string
  ) => Effect.Effect<typeof GpuPrediction.Type, GpuError>;
}>("email-classifier/gateway/GpuClassifier");

export const GpuClassifierLive = Layer.succeed(GpuClassifier, {
  predict: predictGpu,
});

// @effect-diagnostics asyncFunction:off
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { isIPv4 } from "node:net";

import { Data, Effect, Schema } from "effect";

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

const readResponse = async (response: IncomingMessage): Promise<string> => {
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error("GPU response was not HTTP 200");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxResponseBytes) {
      throw new Error("GPU response exceeded the byte limit");
    }
    chunks.push(bytes);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks)
  );
};

const post = (
  peer: GpuPeer,
  body: string,
  signal: AbortSignal
): Promise<string> => {
  const { promise, reject, resolve } = Promise.withResolvers<string>();
  const req = request(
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
    // oxlint-disable-next-line typescript/no-misused-promises -- errors reject the outer promise
    async (response) => {
      try {
        resolve(await readResponse(response));
      } catch (error) {
        reject(error);
      }
    }
  );
  req.once("error", reject);
  req.end(body);
  return promise;
};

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

export const predictGpu = Effect.fnUntraced(function* predictGpu(
  configured: GpuPeer,
  body: string,
  version: string
) {
  const peer = yield* decodePeer(configured);
  const raw = yield* Effect.tryPromise({
    catch: sanitizeError,
    try: (signal) => post(peer, body, signal),
  }).pipe(Effect.timeout("3 seconds"));
  const result = yield* decodeResponse(raw);
  if (result.model_version !== version) {
    return yield* new GpuError({ errorName: "ModelMismatchError" });
  }
  return result;
}, Effect.mapError(sanitizeError));

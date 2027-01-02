import { Context, Effect, Layer, Result, Schema, Stream } from "effect";

const jsonCheck = <A, I>(schema: Schema.Codec<A, I>) => {
  const decode = Schema.decodeEffect(Schema.fromJsonString(schema));
  return (contentType: string, body: string) =>
    contentType === "application/json"
      ? decode(body).pipe(Effect.result, Effect.map(Result.isSuccess))
      : Effect.succeed(false);
};

const healthyStatus = jsonCheck(
  Schema.Struct({ status: Schema.Literal("ok") })
);

export const probes = {
  console: {
    path: "/api/tools",
    valid: jsonCheck(
      Schema.Struct({
        tools: Schema.NonEmptyArray(
          Schema.Struct({ name: Schema.NonEmptyString })
        ),
      })
    ),
  },
  "email-classifier": {
    path: "/readyz",
    valid: jsonCheck(Schema.Struct({ ok: Schema.Literal(true) })),
  },
  executor: { path: "/health", valid: healthyStatus },
  knowledge: { path: "/readyz", valid: healthyStatus },
  t3: {
    path: "/.well-known/t3/environment",
    valid: jsonCheck(
      Schema.Struct({
        environmentId: Schema.NonEmptyString,
        serverVersion: Schema.NonEmptyString,
      })
    ),
  },
};

type Probe = (typeof probes)[keyof typeof probes];
type ProbeResult =
  | { readonly state: "unreachable" }
  | {
      readonly state: "healthy" | "invalid-response" | "http-error";
      readonly status: number;
    };

const readBody = (stream: ReadableStream<Uint8Array>) => {
  const decoder = new TextDecoder();
  return Stream.fromReadableStream({
    evaluate: () => stream,
    onError: () => "unreachable" as const,
  }).pipe(
    Stream.runFoldEffect(
      () => ({ body: "", bytes: 0 }),
      (acc, chunk) => {
        const bytes = acc.bytes + chunk.byteLength;
        return bytes > 65_536
          ? Effect.fail("body-too-large" as const)
          : Effect.succeed({
              body: acc.body + decoder.decode(chunk, { stream: true }),
              bytes,
            });
      }
    ),
    Effect.map(({ body }) => body + decoder.decode())
  );
};

export class DesktopHttps extends Context.Service<
  DesktopHttps,
  { readonly check: (host: string, probe: Probe) => Effect.Effect<ProbeResult> }
>()("homelab/failover-drill/DesktopHttps") {
  static readonly layer = Layer.succeed(DesktopHttps, {
    check: Effect.fnUntraced(function* check(host: string, probe: Probe) {
      const signal = AbortSignal.any([
        yield* Effect.abortSignal,
        AbortSignal.timeout(5000),
      ]);
      return yield* Effect.gen(function* request(): Effect.fn.Return<
        ProbeResult,
        "unreachable" | "body-too-large"
      > {
        const origin = `https://${host}`;
        const response = yield* Effect.tryPromise({
          catch: () => "unreachable" as const,
          try: () =>
            fetch(`${origin}${probe.path}`, {
              ...(probe === probes.console
                ? { headers: { Origin: origin } }
                : {}),
              redirect: "manual",
              signal,
            }),
        });
        const { status } = response;
        if (status !== 200) {
          yield* Effect.ignore(
            Effect.tryPromise({
              catch: () => "cancel-failed" as const,
              try: () => response.body?.cancel() ?? Promise.resolve(),
            })
          );
          return { state: "http-error", status } as const;
        }
        const body = response.body ? yield* readBody(response.body) : "";
        const [type] = (response.headers.get("content-type") ?? "")
          .toLowerCase()
          .split(";");
        const valid = yield* probe.valid(type?.trim() ?? "", body);
        return {
          state: valid ? "healthy" : "invalid-response",
          status,
        } as const;
      }).pipe(
        Effect.result,
        Effect.map((result): ProbeResult => {
          if (Result.isSuccess(result)) {
            return result.success;
          }
          return result.failure === "body-too-large"
            ? { state: "invalid-response", status: 200 }
            : { state: "unreachable" };
        })
      );
    }, Effect.scoped),
  });
}

import { Result, Schema } from "effect";

// The outbound services the console server talks to. A literal keeps the
// name a failure is logged under from arriving as a bare string, so a new
// boundary is a deliberate addition here rather than a typo in a call.
export const Upstream = Schema.Literals([
  "github",
  "kubernetes",
  "loki",
  "victoriametrics",
]);
export type Upstream = typeof Upstream.Type;

// The HTTP methods an upstream call can use; an unsupported one is a caller
// bug, not a string the transport should discover later.
export const HttpMethod = Schema.Literals([
  "DELETE",
  "GET",
  "HEAD",
  "PATCH",
  "POST",
  "PUT",
]);
export type HttpMethod = typeof HttpMethod.Type;

// One outbound call. The path is the route only: a query string can carry a
// token, so it never enters a failure that may be logged.
export const UpstreamCall = Schema.Struct({
  method: HttpMethod,
  path: Schema.String,
});
export type UpstreamCall = typeof UpstreamCall.Type;

const HttpStatus = Schema.Int.check(
  Schema.isBetween({ maximum: 599, minimum: 100 })
);

// What a failed call amounts to, as a tagged union. The kind is the
// machine-readable answer: timeout (the call gave up), unreachable (it never
// answered), or answered (the upstream refused with its own status). Each
// boundary wraps this outcome in its own catalogue-mapped error, so the user
// story names the boundary (GitHub, the cluster, metrics) while the
// diagnostic detail stays here for the logs.
export const UpstreamFailure = Schema.Union([
  Schema.TaggedStruct("timeout", {
    call: UpstreamCall,
    status: Schema.Literal(504),
    timeoutMs: Schema.Int.check(Schema.isGreaterThan(0)),
    upstream: Upstream,
  }),
  Schema.TaggedStruct("unreachable", {
    call: UpstreamCall,
    detail: Schema.String,
    status: Schema.Literal(502),
    upstream: Upstream,
  }),
  Schema.TaggedStruct("answered", {
    call: UpstreamCall,
    detail: Schema.String,
    status: HttpStatus,
    upstream: Upstream,
  }),
]);
export type UpstreamFailure = typeof UpstreamFailure.Type;

// AbortSignal and Effect timeouts surface under these names; matching the
// name keeps this boundary independent of the concrete error class a runtime
// happens to use.
const timeoutNames: ReadonlySet<string> = new Set([
  "AbortError",
  "TimeoutError",
]);

const isTimeout = (cause: unknown): boolean =>
  cause instanceof Error && timeoutNames.has(cause.name);

const detailOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

// Map a transport failure to its typed outcome. A timeout always answers 504
// whatever the upstream would have said; a call that never got a status is
// unreachable (502); an answer keeps the status the upstream chose. The
// configured timeout is carried into the outcome so the log can say which
// budget was exceeded.
export const upstreamFailure = (
  upstream: Upstream,
  call: UpstreamCall,
  cause: unknown,
  options: { readonly status?: number; readonly timeoutMs: number }
): UpstreamFailure => {
  if (isTimeout(cause)) {
    return {
      _tag: "timeout",
      call,
      status: 504,
      timeoutMs: options.timeoutMs,
      upstream,
    };
  }
  const detail = detailOf(cause);
  if (options.status === undefined) {
    return { _tag: "unreachable", call, detail, status: 502, upstream };
  }
  return {
    _tag: "answered",
    call,
    detail,
    status: options.status,
    upstream,
  };
};

// The line a boundary logs for a failure. The catalogue owns the words a
// person sees; this is diagnostic detail only, so it names the upstream and
// never a response body or credential.
export const upstreamFailureMessage = (failure: UpstreamFailure): string => {
  if (failure._tag === "timeout") {
    return `${failure.upstream} timed out after ${failure.timeoutMs}ms`;
  }
  if (failure._tag === "unreachable") {
    return `${failure.upstream} unreachable: ${failure.detail}`;
  }
  return failure.detail;
};

// The deadlines Console ran under: one per outbound call, one for a whole
// request that may chain several. They are policy defaults, not readings, so
// a missing variable takes the default while a present-but-invalid one fails
// the decode instead of being clamped into a number nobody chose.
export const UpstreamTimeouts = Schema.Struct({
  requestMs: Schema.Int.check(Schema.isGreaterThan(0)),
  upstreamMs: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type UpstreamTimeouts = typeof UpstreamTimeouts.Type;

export const defaultUpstreamTimeouts: UpstreamTimeouts = {
  requestMs: 30_000,
  upstreamMs: 10_000,
};

export const REQUEST_TIMEOUT_ENV = "CONSOLE_REQUEST_TIMEOUT_MS";
export const UPSTREAM_TIMEOUT_ENV = "CONSOLE_UPSTREAM_TIMEOUT_MS";

const PositiveIntFromString = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0)
);

// Only the two variables the timeouts read are declared, so an unrelated
// environment entry cannot fail this decode.
export const UpstreamTimeoutEnv = Schema.Struct({
  [REQUEST_TIMEOUT_ENV]: Schema.optional(PositiveIntFromString),
  [UPSTREAM_TIMEOUT_ENV]: Schema.optional(PositiveIntFromString),
});

// Decode the deadlines from an environment record. The caller supplies the
// record (rather than this module reading process.env at import) so the
// server can decode the same values its configuration reports, and a test
// can prove the default and the invalid paths without mutating the process.
export const decodeUpstreamTimeouts = (
  env: Readonly<Record<string, string | undefined>>
): Result.Result<UpstreamTimeouts, Schema.SchemaError> =>
  Schema.decodeResult(UpstreamTimeoutEnv)(env).pipe(
    Result.map((decoded) => ({
      requestMs:
        decoded[REQUEST_TIMEOUT_ENV] ?? defaultUpstreamTimeouts.requestMs,
      upstreamMs:
        decoded[UPSTREAM_TIMEOUT_ENV] ?? defaultUpstreamTimeouts.upstreamMs,
    }))
  );

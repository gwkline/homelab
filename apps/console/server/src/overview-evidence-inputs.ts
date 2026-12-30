import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { isIPv4 } from "node:net";

import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

export type InputFailure = "absent" | "denied" | "unavailable";
type Read = <A>(
  path: string,
  schema: Schema.Decoder<A>
) => Effect.Effect<A, InputFailure>;

export interface EvidenceInputs {
  readonly get: Read;
  readonly jobs: <A>(
    namespace: string,
    schema: Schema.Decoder<A>
  ) => Effect.Effect<readonly A[], InputFailure>;
  readonly metric: <A>(
    query: string,
    now: number,
    schema: Schema.Decoder<A>
  ) => Effect.Effect<A, InputFailure>;
  readonly workPodStats: <A>(
    schema: Schema.Decoder<A>
  ) => Effect.Effect<A, InputFailure>;
}

const account = "/var/run/secrets/kubernetes.io/serviceaccount";
const kubeBase = "https://kubernetes.default.svc";
const metricsBase = "http://victoriametrics.agents.svc:8428";
const maxResponseBytes = 4 * 1024 * 1024;
const inputFailure = (status: number): InputFailure => {
  if (status === 401 || status === 403) {
    return "denied";
  }
  return status === 404 ? "absent" : "unavailable";
};

const decode = <A>(schema: Schema.Decoder<A>, raw: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(raw).pipe(
    Effect.mapError((): InputFailure => "unavailable")
  );

const accountFile = (name: string) =>
  Effect.tryPromise({
    catch: (): InputFailure => "unavailable",
    try: () => readFile(`${account}/${name}`, "utf-8"),
  });

const credentials = Effect.gen(function* () {
  const [token, ca] = yield* Effect.all(
    [accountFile("token"), accountFile("ca.crt")],
    { concurrency: 2 }
  );
  if (!token.trim() || !ca.trim()) {
    return yield* Effect.fail<InputFailure>("unavailable");
  }
  return { ca, token: token.trim() };
});

const kube = (url: string, method: "GET" | "PATCH", body?: string) =>
  Effect.gen(function* () {
    const { ca, token } = yield* credentials;
    const reply = yield* Effect.tryPromise({
      catch: (): InputFailure => "unavailable",
      try: () => {
        const { promise, reject, resolve } = Promise.withResolvers<{
          body: string;
          status: number;
        }>();
        const req = request(
          url,
          {
            ca,
            headers: {
              accept: "application/json",
              authorization: `Bearer ${token}`,
              ...(body === undefined
                ? {}
                : {
                    "content-length": String(Buffer.byteLength(body)),
                    "content-type": "application/merge-patch+json",
                  }),
            },
            method,
            signal: AbortSignal.timeout(8000),
          },
          (res) => {
            const status = res.statusCode ?? 0;
            res.on("error", reject);
            if (method === "PATCH" || status !== 200) {
              resolve({ body: "", status });
              res.destroy();
              return;
            }
            res.setEncoding("utf-8");
            let raw = "";
            res.on("data", (chunk: string) => {
              raw += chunk;
              if (raw.length > maxResponseBytes) {
                res.destroy(new Error("Response too large"));
              }
            });
            res.on("end", () => resolve({ body: raw, status }));
          }
        );
        req.on("error", reject);
        req.end(body);
        return promise;
      },
    });
    return yield* reply.status === 200
      ? Effect.succeed(reply.body)
      : Effect.fail(inputFailure(reply.status));
  });

const get: Read = (path, schema) =>
  kube(`${kubeBase}${path}`, "GET").pipe(
    Effect.flatMap((raw) => decode(schema, raw))
  );

const workNode = Schema.Struct({
  status: Schema.Struct({
    addresses: Schema.Array(
      Schema.Struct({ address: Schema.String, type: Schema.String })
    ),
  }),
});

export const liveEvidenceInputs: EvidenceInputs = {
  get,
  jobs: (namespace, schema) =>
    Effect.gen(function* () {
      const list = Schema.Struct({
        items: Schema.Array(schema),
        metadata: Schema.Struct({
          continue: Schema.optionalKey(Schema.String),
        }),
      });
      const path = `/apis/batch/v1/namespaces/${namespace}/jobs`;
      const items = [];
      let cursor = "";
      do {
        const page = yield* get(
          `${path}?limit=100&continue=${encodeURIComponent(cursor)}`,
          list
        );
        items.push(...page.items);
        cursor = page.metadata.continue ?? "";
      } while (cursor !== "");
      return items;
    }),
  metric: (query, now, schema) =>
    Effect.gen(function* () {
      const url = new URL("/api/v1/query", metricsBase);
      url.searchParams.set("query", query);
      url.searchParams.set("time", String(now / 1000));
      const client = yield* HttpClient.HttpClient;
      const reply = yield* client
        .execute(HttpClientRequest.get(url))
        .pipe(Effect.mapError((): InputFailure => "unavailable"));
      if (reply.status !== 200) {
        return yield* Effect.fail(inputFailure(reply.status));
      }
      const raw = yield* reply.text.pipe(
        Effect.mapError((): InputFailure => "unavailable")
      );
      return yield* decode(schema, raw);
    }).pipe(
      Effect.timeout("8 seconds"),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail<InputFailure>("unavailable")
      ),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provide(FetchHttpClient.layer)
    ),
  workPodStats: (schema) =>
    Effect.gen(function* () {
      const node = yield* get("/api/v1/nodes/agent-1", workNode);
      const ip = node.status.addresses.find(
        ({ address, type }) =>
          type === "InternalIP" &&
          isIPv4(address) &&
          address.startsWith("192.168.")
      )?.address;
      if (!ip) {
        return yield* Effect.fail<InputFailure>("unavailable");
      }
      // Kubelet webhook authorizes this path as nodes/stats, not nodes/proxy.
      const raw = yield* kube(`https://${ip}:10250/stats/summary`, "GET");
      return yield* decode(schema, raw);
    }),
};

export const publishConfigMap = (name: string, key: string, payload: string) =>
  kube(
    `${kubeBase}/api/v1/namespaces/agents/configmaps/${name}`,
    "PATCH",
    JSON.stringify({ data: { [key]: payload } })
  );

export const publishEvidenceConfigMap = (payload: string) =>
  publishConfigMap(
    "console-overview-evidence",
    "overview-evidence.json",
    payload
  );

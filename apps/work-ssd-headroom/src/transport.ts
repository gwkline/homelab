import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { Effect, Schedule, Schema } from "effect";

import { availableBytes, decodeState, query } from "./monitor.ts";
import type { Failure, Monitor } from "./monitor.ts";

const statePath =
  "/api/v1/namespaces/agents/configmaps/work-ssd-headroom-state";
const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount";
const stateKey = "alarm-v1.json";
const configMap = Schema.Struct({
  data: Schema.Record(Schema.String, Schema.String),
  metadata: Schema.Struct({ resourceVersion: Schema.NonEmptyString }),
});

interface RequestOptions {
  readonly body?: string;
  readonly ca?: string;
  readonly headers?: Record<string, string>;
  readonly method: "GET" | "PATCH" | "POST";
  readonly readBody?: boolean;
}

interface Reply {
  readonly body: string;
  readonly status: number;
}

export type Send = (url: URL, options: RequestOptions) => Promise<Reply>;

const sendHttp: Send = (url, options) => {
  const { promise, resolve, reject } = Promise.withResolvers<Reply>();
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const req = request(
    url,
    {
      ca: options.ca,
      headers: options.headers,
      method: options.method,
      signal: AbortSignal.timeout(8000),
    },
    (response) => {
      const status = response.statusCode ?? 0;
      response.on("error", reject);
      if (!options.readBody || status < 200 || status >= 300) {
        resolve({ body: "", status });
        response.destroy();
        return;
      }
      response.setEncoding("utf-8");
      let body = "";
      response.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > 65_536) {
          response.destroy(new Error("response too large"));
        }
      });
      response.on("end", () => resolve({ body, status }));
    }
  );
  req.on("error", reject);
  req.end(options.body);
  return promise;
};

const content = (body: string, type: string) => ({
  "content-length": String(Buffer.byteLength(body)),
  "content-type": type,
});
const messages = {
  critical:
    "Work SSD headroom is critical (below the critical threshold or not yet recovered). Protect active work and contact an operator.",
  healthy: "Work SSD headroom alarm cleared.",
  unknown:
    "Work SSD headroom cannot be verified. Check monitoring before starting heavy work.",
  warning:
    "Work SSD headroom is low. Protect active work and contact an operator.",
} as const;
const retries = Schedule.recurs(2).pipe(
  Schedule.addDelay(() => Effect.succeed("1 second"))
);
const json = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

interface RuntimeOptions {
  readonly notifyUrl: string | undefined;
  readonly clock?: () => number;
  readonly readCredential?: (path: string) => Promise<string>;
  readonly send?: Send;
}

export const makeMonitor = ({
  notifyUrl,
  clock = Date.now,
  readCredential = (path) => readFile(path, "utf-8"),
  send = sendHttp,
}: RuntimeOptions) =>
  Effect.gen(function* makeRuntimeMonitor() {
    const notify = yield* Effect.try({
      catch: (): Failure => "configuration",
      try: () => {
        const url = new URL(notifyUrl ?? "");
        if (
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          url.hash
        ) {
          throw new Error("invalid destination");
        }
        return url;
      },
    });
    const credential = (file: string) =>
      Effect.tryPromise({
        catch: (): Failure => "credentials",
        try: () => readCredential(`${serviceAccount}/${file}`),
      });
    const rawToken = yield* credential("token");
    const token = rawToken.trim();
    const ca = yield* credential("ca.crt");
    if (token === "" || ca.trim() === "") {
      return yield* Effect.fail<Failure>("credentials");
    }
    const stateUrl = new URL(statePath, "https://kubernetes.default.svc");
    const kubernetes = (method: "GET" | "PATCH", body?: string) =>
      Effect.gen(function* callKubernetes() {
        const reply = yield* Effect.tryPromise({
          catch: (): Failure => "state-unavailable",
          try: () =>
            send(stateUrl, {
              ...(body === undefined ? {} : { body }),
              ca,
              headers: {
                authorization: `Bearer ${token}`,
                ...(body === undefined
                  ? {}
                  : content(body, "application/merge-patch+json")),
              },
              method,
              readBody: method === "GET",
            }),
        });
        if (reply.status === 404) {
          return yield* Effect.fail<Failure>("state-missing");
        }
        if (reply.status === 401 || reply.status === 403) {
          return yield* Effect.fail<Failure>("state-unauthorized");
        }
        if (reply.status === 409) {
          return yield* Effect.fail<Failure>("state-conflict");
        }
        if (reply.status < 200 || reply.status >= 300) {
          return yield* Effect.fail<Failure>("state-unavailable");
        }
        return reply.body;
      });
    const read = Effect.gen(function* readState() {
      const raw = yield* kubernetes("GET");
      const result = Schema.decodeOption(Schema.fromJsonString(configMap))(raw);
      if (result._tag === "None") {
        return yield* Effect.fail<Failure>("state-invalid");
      }
      const state = decodeState(result.value.data[stateKey]);
      if (state._tag === "None") {
        return yield* Effect.fail<Failure>("state-invalid");
      }
      return {
        state: state.value,
        version: result.value.metadata.resourceVersion,
      };
    });
    return {
      clock,
      measure: (now) => {
        const url = new URL(
          "/api/v1/query",
          "http://victoriametrics.agents.svc:8428"
        );
        url.searchParams.set("query", query);
        url.searchParams.set("time", String(now / 1000));
        return Effect.tryPromise({
          catch: (): Failure => "telemetry",
          try: () => send(url, { method: "GET", readBody: true }),
        }).pipe(
          Effect.flatMap(({ body, status }) =>
            status === 200
              ? Effect.succeed(body)
              : Effect.fail<Failure>("telemetry")
          ),
          Effect.retry(retries),
          Effect.map((body) => {
            const parsed = json(body);
            return parsed._tag === "Some"
              ? availableBytes(parsed.value, now)
              : null;
          }),
          Effect.orElseSucceed(() => null)
        );
      },
      publish: (status) => {
        const body = messages[status];
        return Effect.gen(function* publishStatus() {
          const reply = yield* Effect.tryPromise({
            catch: (): Failure => "delivery",
            try: () =>
              send(notify, {
                body,
                headers: content(body, "text/plain; charset=utf-8"),
                method: "POST",
              }),
          });
          if (reply.status < 200 || reply.status >= 300) {
            return yield* Effect.fail<Failure>(
              reply.status >= 500 ||
                reply.status === 429 ||
                reply.status === 408
                ? "delivery"
                : "delivery-rejected"
            );
          }
        }).pipe(
          Effect.retry({
            schedule: retries,
            while: (error) => error === "delivery",
          })
        );
      },
      read,
      save: (state, resourceVersion) =>
        Effect.asVoid(
          kubernetes(
            "PATCH",
            JSON.stringify({
              data: { [stateKey]: JSON.stringify(state) },
              metadata: { resourceVersion },
            })
          )
        ),
    } satisfies Monitor;
  });

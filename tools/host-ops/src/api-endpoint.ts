import { X509Certificate } from "node:crypto";
import { Agent, request } from "node:https";
import { isIP } from "node:net";
import type { PeerCertificate } from "node:tls";
import { checkServerIdentity } from "node:tls";

import { Effect } from "effect";

import type { Credentials, Endpoint } from "./api-endpoint-parse.ts";
import {
  loadEndpointInputs,
  parseApiEndpointArgs,
} from "./api-endpoint-parse.ts";
import type { CliOutcome } from "./errors.ts";

type ProbeFailure =
  | "stale-dns"
  | "permission-failure"
  | "wrong-cluster"
  | "trust-error"
  | "timeout"
  | "unreachable";
type ProbeStatus = "healthy" | ProbeFailure;
type SmokeStatus =
  | "ok"
  | "single-server-degraded"
  | "auth-error"
  | "trust-error"
  | "wrong-cluster"
  | "all-down";
type Response = { readonly body: string } | { readonly failure: ProbeFailure };

interface ProbeInputs {
  readonly ca: Uint8Array;
  readonly credentials: Credentials;
  readonly clusterIdentity: string;
}

const unavailable = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETRESET",
  "ENETDOWN",
  "EADDRNOTAVAIL",
  "EPIPE",
  "EPROTO",
]);

const requestFailure = (error: unknown, signal: AbortSignal): ProbeFailure => {
  const code =
    error instanceof Error && "code" in error ? error.code : undefined;
  if (signal.aborted || code === "ETIMEDOUT") {
    return "timeout";
  }
  if (typeof code === "string") {
    if (code === "ENOTFOUND" || code.startsWith("EAI_")) {
      return "stale-dns";
    }
    if (unavailable.has(code)) {
      return "unreachable";
    }
  }
  return "trust-error";
};

const httpFailure = (status: number): ProbeFailure | undefined => {
  if (status === 401 || status === 403) {
    return "permission-failure";
  }
  if (status >= 300 && status < 400) {
    return "trust-error";
  }
  return status === 200 ? undefined : "unreachable";
};

const identityPath = "/api/v1/namespaces/kube-system";
const read = (
  url: string,
  route: "/readyz" | typeof identityPath,
  agent: Agent,
  token: string | undefined,
  signal: AbortSignal,
  timeoutMs: number,
  abort: () => void
): Promise<Response> => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const fail = (error: unknown) =>
    resolve({ failure: requestFailure(error, signal) });
  try {
    const req = request(
      new URL(route, url),
      {
        agent,
        headers:
          token === undefined
            ? undefined
            : { authorization: `Bearer ${token}` },
        method: "GET",
        signal,
        timeout: timeoutMs,
      },
      (response) => {
        response.once("error", fail);
        const failure = httpFailure(response.statusCode ?? 0);
        if (failure) {
          resolve({ failure });
          response.destroy();
          return;
        }
        let body = "";
        response.setEncoding("utf-8");
        response.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 1024 * 1024) {
            resolve({ failure: "trust-error" });
            response.destroy();
          }
        });
        response.once("end", () => resolve({ body }));
      }
    );
    req.once("timeout", abort);
    req.once("error", fail);
    req.end();
  } catch (error) {
    fail(error);
  }
  return promise;
};

const checkIdentity = (body: string, expected: string): ProbeStatus => {
  try {
    const data: unknown = JSON.parse(body);
    if (typeof data === "object" && data !== null && "metadata" in data) {
      const { metadata } = data;
      if (
        typeof metadata === "object" &&
        metadata !== null &&
        "uid" in metadata &&
        typeof metadata.uid === "string" &&
        metadata.uid.length > 0
      ) {
        return metadata.uid === expected ? "healthy" : "wrong-cluster";
      }
    }
  } catch {
    return "trust-error";
  }
  return "trust-error";
};

export const checkEndpointSan = (
  host: string,
  peer: PeerCertificate
): Error | undefined => {
  const error = checkServerIdentity(host, peer);
  if (error) {
    return error;
  }
  const cert = new X509Certificate(peer.raw);
  const dnsHost = host.endsWith(".") ? host.slice(0, -1) : host;
  const san = isIP(host)
    ? cert.checkIP(host)
    : cert.checkHost(dnsHost, { partialWildcards: false, subject: "never" });
  return san ? undefined : new Error("API endpoint requires a matching SAN");
};

const openProbe = ({ ca, credentials }: ProbeInputs, timeoutMs: number) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const agent = new Agent({
    ca: Buffer.from(ca),
    checkServerIdentity: checkEndpointSan,
    keepAlive: true,
    rejectUnauthorized: true,
    ...("cert" in credentials
      ? {
          cert: Buffer.from(credentials.cert),
          key: Buffer.from(credentials.key),
        }
      : {}),
  });
  const timer = setTimeout(abort, timeoutMs);
  const token = "token" in credentials ? credentials.token : undefined;
  return {
    close: () => {
      clearTimeout(timer);
      agent.destroy();
    },
    get: (url: string, route: "/readyz" | typeof identityPath) =>
      Effect.promise((cancel) =>
        read(
          url,
          route,
          agent,
          token,
          AbortSignal.any([cancel, controller.signal]),
          timeoutMs,
          abort
        )
      ),
  };
};

const probe = Effect.fnUntraced(function* (
  endpoint: Endpoint,
  inputs: ProbeInputs,
  timeoutMs: number
) {
  const session = yield* Effect.acquireRelease(
    Effect.sync(() => openProbe(inputs, timeoutMs)),
    ({ close }) => Effect.sync(close)
  );
  const identity = yield* session.get(endpoint.url, identityPath);
  if ("failure" in identity) {
    return identity.failure;
  }
  const identified = checkIdentity(identity.body, inputs.clusterIdentity);
  if (identified !== "healthy") {
    return identified;
  }
  const ready = yield* session.get(endpoint.url, "/readyz");
  return "failure" in ready ? ready.failure : "healthy";
}, Effect.scoped);

const shellWord = (word: string): string =>
  `'${word.replaceAll("'", "'\\''")}'`;
const noReplay =
  "Never automatically replay a mutation after a timeout; verify its outcome first.";

const hardStop = (status: ProbeStatus): SmokeStatus | undefined => {
  switch (status) {
    case "permission-failure": {
      return "auth-error";
    }
    case "trust-error":
    case "wrong-cluster": {
      return status;
    }
    default: {
      return undefined;
    }
  }
};

const summarize = (
  healthyCount: number,
  endpointCount: number
): SmokeStatus => {
  if (healthyCount === 0) {
    return "all-down";
  }
  return healthyCount === 1 && endpointCount > 1
    ? "single-server-degraded"
    : "ok";
};

const encodeReport = (report: object): string => JSON.stringify(report);

export const runApiEndpoint = Effect.fnUntraced(function* (
  args: readonly string[]
) {
  const options = yield* parseApiEndpointArgs(args);
  const inputs = yield* loadEndpointInputs(options);
  const results: {
    readonly url: string;
    readonly kind: Endpoint["kind"];
    readonly status: ProbeStatus;
  }[] = [];
  let stop: SmokeStatus | undefined;
  for (const endpoint of inputs.endpoints) {
    const status = yield* probe(endpoint, inputs, options.timeoutMs);
    results.push({ kind: endpoint.kind, status, url: endpoint.url });
    stop = hardStop(status);
    if (stop) {
      break;
    }
  }
  const healthy = results.filter(({ status }) => status === "healthy");
  const selected = stop ? undefined : healthy[0];
  const status = stop ?? summarize(healthy.length, inputs.endpoints.length);
  const kubectl = selected
    ? `kubectl --kubeconfig ${shellWord(options.kubeconfig)} --context ${shellWord(options.context)} --server=${shellWord(selected.url)} get --raw=/readyz`
    : undefined;
  return {
    exitCode: selected ? 0 : 1,
    stderr: [],
    stdout: options.json
      ? [
          encodeReport({
            endpoints: results,
            kubectl,
            selected,
            status,
            warning: noReplay,
          }),
        ]
      : [
          status,
          ...results.map(
            ({ url, kind, status: result }) => `${kind} ${url}: ${result}`
          ),
          ...(kubectl
            ? [`Optional read-only kubectl invocation: ${kubectl}`]
            : []),
          noReplay,
        ],
  } satisfies CliOutcome;
});

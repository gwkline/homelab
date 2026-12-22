import type {
  LogSearchEntry,
  LogSearchInput,
  LogSearchResult,
} from "@homelab/api/log-search";
import { redactPodLogLine } from "@homelab/k8s/logs";
import {
  Clock,
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Semaphore,
  Stream,
} from "effect";

import { decodeResponse } from "./decode.ts";
import type { LokiResponse } from "./decode.ts";

const MAX_LINES = 100;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;

const endpointOf = (base: string | undefined) => {
  if (base === undefined || !URL.canParse(base)) {
    return null;
  }
  const url = new URL(base);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.pathname !== "/"
  ) {
    return null;
  }
  return new URL("/loki/api/v1/query_range", url);
};

const logQl = ({ namespace, query, service }: LogSearchInput): string => {
  const namespaceMatcher =
    namespace === ""
      ? 'namespace=~"agents|sandbox"'
      : `namespace=${JSON.stringify(namespace)}`;
  const name = JSON.stringify(service);
  const serviceFilter =
    service === ""
      ? ""
      : ` | workload=${name} or (workload="" and container=${name})`;
  const lineFilter = query === "" ? "" : ` |= ${JSON.stringify(query)}`;
  return `{${namespaceMatcher}}${serviceFilter}${lineFilter}`;
};

const requestFailed = () => "Loki request failed" as const;

const readResponse = Effect.fnUntraced(function* (response: Response) {
  const { body } = response;
  if (body === null) {
    return yield* Effect.fail(requestFailed());
  }
  if (!response.ok) {
    yield* Effect.tryPromise({
      catch: requestFailed,
      try: () => body.cancel(),
    });
    return yield* Effect.fail(requestFailed());
  }
  const text = yield* Stream.fromReadableStream({
    evaluate: () => body,
    onError: requestFailed,
  }).pipe(
    Stream.mapAccumEffect(
      () => 0,
      (bytes, chunk) => {
        const next = bytes + chunk.byteLength;
        return next > MAX_RESPONSE_BYTES
          ? Effect.fail(requestFailed())
          : Effect.succeed([next, [chunk]] as const);
      }
    ),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (bodyText, chunk) => bodyText + chunk
    )
  );
  return yield* decodeResponse(text);
});

const projectEntries = (
  response: LokiResponse,
  input: LogSearchInput
): readonly LogSearchEntry[] =>
  response.data.result
    .flatMap(({ stream, values }) => {
      const { namespace } = stream;
      const service = stream.workload || stream.container || "";
      if (
        (namespace !== "agents" && namespace !== "sandbox") ||
        (input.namespace !== "" && input.namespace !== namespace) ||
        (input.service !== "" && input.service !== service)
      ) {
        return [];
      }
      return values.flatMap<LogSearchEntry>(([ns, line]) => {
        const display = redactPodLogLine(line).slice(0, 512);
        return display.includes(input.query)
          ? [
              {
                at: ns.padStart(19, "0"),
                container: (stream.container ?? "").slice(0, 100),
                line: display,
                namespace,
                pod: (stream.pod ?? "").slice(0, 253),
                service: service.slice(0, 100),
              },
            ]
          : [];
      });
    })
    .toSorted((left, right) => right.at.localeCompare(left.at))
    .slice(0, MAX_LINES);

export const makeLogSearch =
  (base?: string, fetcher: typeof fetch = globalThis.fetch) =>
  (input: LogSearchInput): Effect.Effect<LogSearchResult> => {
    const endpoint = endpointOf(base);
    if (endpoint === null) {
      return Effect.succeed({ _tag: "unconfigured" });
    }
    return Effect.gen(function* () {
      const end = yield* Clock.currentTimeMillis;
      endpoint.searchParams.set("query", logQl(input));
      endpoint.searchParams.set("start", `${end - HOUR_MS}000000`);
      endpoint.searchParams.set("end", `${end}000000`);
      endpoint.searchParams.set("direction", "backward");
      endpoint.searchParams.set("limit", String(MAX_LINES));
      const response = yield* Effect.tryPromise({
        catch: requestFailed,
        try: (signal) =>
          fetcher(endpoint, {
            headers: { accept: "application/json" },
            redirect: "error",
            signal,
          }),
      }).pipe(Effect.flatMap(readResponse));
      return {
        _tag: "available" as const,
        entries: projectEntries(response, input),
      };
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => ({ _tag: "unavailable" as const }))
    );
  };

export class LogSearchService extends Context.Service<
  LogSearchService,
  ReturnType<typeof makeLogSearch>
>()("console/LogSearch") {}

export const LogSearchLive = Layer.effect(
  LogSearchService,
  Effect.gen(function* () {
    const base = yield* Config.option(Config.String("CONSOLE_LOKI_URL"));
    const semaphore = yield* Semaphore.make(2);
    const search = makeLogSearch(Option.getOrUndefined(base));
    return (input: LogSearchInput) => semaphore.withPermit(search(input));
  })
);

import { Effect, Semaphore } from "effect";
import type { Redacted } from "effect";

import type { Logger } from "../../shared/log.ts";
import { createClient, fixtureOrigin } from "./client.ts";
import { admit, decodeLimits, failure } from "./contract.ts";
import type { TransportLimits } from "./contract.ts";
import { createStore } from "./store.ts";

export type { ApprovedBinding, IngestionFailure } from "./contract.ts";
export { PersonalIngestionError } from "./contract.ts";

export interface FixtureTransportOptions {
  readonly origin: string;
  readonly credentials: Redacted.Redacted<string>;
  readonly limits?: Partial<TransportLimits>;
  readonly logger?: Pick<Logger, "info">;
  readonly makeFetch?: () => typeof fetch;
}

const defaults: TransportLimits = {
  maxPages: 128,
  maxRetries: 2,
  maxRetryDelayMs: 1000,
  minRequestIntervalMs: 20,
  timeoutMs: 1000,
};

// The binding comes from trusted operator configuration, never a gateway response.
export const openSyntheticIngestion = Effect.fnUntraced(
  function* openSyntheticIngestion(
    trustedBinding: unknown,
    options: FixtureTransportOptions
  ) {
    const binding = yield* admit(trustedBinding);
    const origin = yield* fixtureOrigin(options.origin);
    const limits = yield* decodeLimits({ ...defaults, ...options.limits }).pipe(
      Effect.mapError(() => failure("InvalidConfiguration"))
    );
    const http = yield* Effect.try({
      catch: () => failure("UnavailableGateway"),
      try: () => options.makeFetch?.() ?? fetch,
    });
    const client = createClient(http, origin, binding, limits);
    const store = createStore(binding);
    const serial = Semaphore.makeUnsafe(1);

    const sync = Effect.gen(function* sync() {
      const session = yield* client.initialize(options.credentials);
      let cursor = store.cursor();
      if (session.headCursor < cursor) {
        return yield* failure("IncompleteHistory");
      }

      const batches = [];
      for (let page = 1; page <= limits.maxPages; page += 1) {
        const frame = yield* client.list(session, cursor);
        const staged = store.stage(frame, cursor, session.headCursor);
        if ("error" in staged) {
          return yield* failure(staged.error);
        }
        batches.push(staged.records);
        cursor = frame.nextCursor;
        if (!frame.hasMore) {
          const records = batches.flat();
          store.commit(cursor, records);
          // An observability failure must not turn a committed sync into a failed one.
          yield* Effect.try(() =>
            options.logger?.info("Personal ingestion committed", {
              itemCount: records.length,
              pageCount: page,
              version: "v2",
            })
          ).pipe(Effect.ignore);
          return { itemCount: records.length, pageCount: page };
        }
      }
      return yield* failure("PageLimitExceeded");
    }).pipe(serial.withPermits(1), Effect.withSpan("personal.ingestion.sync"));

    return { snapshot: store.snapshot, sync };
  }
);

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { inspect } from "node:util";

import { it } from "@effect/vitest";
import { Effect, Fiber, Redacted, Result, Schema, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, expect, vi } from "vitest";

import * as clientModule from "../../src/personal/transport/client.ts";
import { openSyntheticIngestion } from "../../src/personal/transport/index.ts";
import type {
  FixtureTransportOptions,
  IngestionFailure,
} from "../../src/personal/transport/index.ts";
import * as storeModule from "../../src/personal/transport/store.ts";
import { createJsonLogger } from "../../src/shared/log.ts";

const scope = { ownerId: "fixture-owner", sourceId: "fixture-source" };
const approval = {
  ...scope,
  approvalId: "fixture-approval",
  approved: true,
  provenance: "dedicated_personal",
};
const credentialCanary = "fixture-credential-canary";
const tokenCanary = "fixture-session-token-canary";
const sessionCanary = "fixture-session-id-canary";
const payloadCanary = "fixture-personal-payload-canary";
const run = Effect.runPromise;
const options = (origin: string): FixtureTransportOptions => ({
  credentials: Redacted.make(credentialCanary),
  limits: { minRequestIntervalMs: 0, timeoutMs: 2000 },
  origin,
});
const open = (origin: string, limits?: FixtureTransportOptions["limits"]) =>
  run(
    openSyntheticIngestion(approval, {
      ...options(origin),
      limits: { ...options(origin).limits, ...limits },
    })
  );

const expectFailure = async <A, E>(
  effect: Effect.Effect<A, E>,
  reason: IngestionFailure
) => {
  const result = await run(Effect.result(effect));
  expect(result._tag).toBe("Failure");
  if (Result.isFailure(result)) {
    expect(result.failure).toMatchObject({
      _tag: "PersonalIngestionError",
      reason,
    });
    return result.failure;
  }
  throw new Error("Expected a typed ingestion failure");
};

const record = (sequence: number, binding = scope) => ({
  ...binding,
  content: payloadCanary,
  sequence,
});
const session = (headCursor: number, binding = scope) => ({
  ...binding,
  expiresAt: Date.now() + 15_000,
  headCursor,
  sessionId: sessionCanary,
  sessionToken: tokenCanary,
  status: "ok",
  version: "v2",
});
const page = (
  nextCursor: number,
  items = [record(nextCursor)],
  hasMore = false,
  binding = scope
) => ({
  ...binding,
  hasMore,
  items,
  logEnvelope: { event: "page", itemCount: items.length },
  nextCursor,
  status: "ok",
  truncated: false,
  version: "v2",
});

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      cursor: Schema.optional(Schema.Int),
      ownerId: Schema.String,
      sessionId: Schema.optional(Schema.String),
      sourceId: Schema.String,
      version: Schema.Literal("v2"),
    })
  )
);

const json = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const closers = new Set<() => Promise<void>>();
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...closers].map((close) => close()));
});

const fakeGateway = async (
  respond: (
    request: IncomingMessage,
    response: ServerResponse,
    body: ReturnType<typeof decodeRequest>
  ) => void
) => {
  const server = createServer((request, response) => {
    const handle = async () => {
      request.setEncoding("utf-8");
      let body = "";
      for await (const chunk of request) {
        body += chunk;
      }
      respond(request, response, decodeRequest(body));
    };
    void handle().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Fixture gateway did not bind");
  }
  const close = () =>
    new Promise<void>((resolve, reject) => {
      closers.delete(close);
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  closers.add(close);
  return { close, origin: `http://127.0.0.1:${address.port}` };
};

it("keeps all downstream calls at zero for missing, shared, mixed, legacy or unapproved binding", async () => {
  const makeStore = storeModule.createStore;
  const createClient = vi.spyOn(clientModule, "createClient");
  const createStore = vi.spyOn(storeModule, "createStore");
  const initialize = vi.fn();
  const enumerate = vi.fn();
  const readData = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>((url) => {
    if (String(url).endsWith("/v2/session")) {
      initialize();
    } else {
      enumerate();
    }
    readData();
    return Promise.reject(new Error("Fixture requests must be blocked"));
  });
  const makeFetch = vi.fn(() => fetch);
  const log = vi.fn();
  const index = vi.fn();
  createStore.mockImplementation((binding) => {
    const store = makeStore(binding);
    return { ...store, commit: index };
  });
  for (const candidate of [
    undefined,
    null,
    {},
    scope,
    Object.create(approval),
    [approval],
    { ...approval, approvalId: "" },
    { ...approval, ownerId: " " },
    { ...approval, sourceId: undefined },
    { ...approval, approved: false },
    { ...approval, provenance: ["dedicated_personal", "mixed"] },
    ...["shared", "mixed", "legacy", "unknown"].map((provenance) => ({
      ...approval,
      provenance,
    })),
  ]) {
    await expectFailure(
      openSyntheticIngestion(candidate, {
        ...options("http://127.0.0.1:12345"),
        logger: { info: log },
        makeFetch,
      }),
      "SourceNotApproved"
    );
  }
  for (const spy of [
    createClient,
    createStore,
    makeFetch,
    initialize,
    enumerate,
    readData,
    index,
    log,
  ]) {
    expect(spy).toHaveBeenCalledTimes(0);
  }
});

it("performs the scoped handshake, commits all pages and leaves replayed history unchanged", async () => {
  const traffic: { path: string | undefined; cursor: number | undefined }[] =
    [];
  const gateway = await fakeGateway((request, response, body) => {
    traffic.push({ cursor: body.cursor, path: request.url });
    if (body.ownerId !== scope.ownerId || body.sourceId !== scope.sourceId) {
      return json(response, null, 403);
    }
    if (request.url === "/v2/session") {
      return request.headers.authorization === `Bearer ${credentialCanary}` &&
        request.headers["idempotency-key"]
        ? json(response, session(2))
        : json(response, null, 403);
    }
    if (
      request.headers.authorization !== `Bearer ${tokenCanary}` ||
      body.sessionId !== sessionCanary
    ) {
      return json(response, null, 403);
    }
    if (body.cursor === 0) {
      return json(response, page(1, [record(1)], true));
    }
    if (body.cursor === 1) {
      return json(response, page(2));
    }
    return json(response, page(2, []));
  });
  const log: string[] = [];
  const transport = await run(
    openSyntheticIngestion(approval, {
      ...options(gateway.origin),
      logger: createJsonLogger((line) => log.push(line)),
    })
  );
  expect(transport.snapshot()).toEqual({ cursor: 0, records: [] });
  expect(await run(transport.sync)).toEqual({ itemCount: 2, pageCount: 2 });
  const committed = transport.snapshot();
  expect(committed.cursor).toBe(2);
  expect(committed.records.map(({ sequence }) => sequence)).toEqual([1, 2]);
  expect(
    committed.records[0] &&
      Redacted.value(committed.records[0].content) === payloadCanary
  ).toBe(true);
  expect(await run(transport.sync)).toEqual({ itemCount: 0, pageCount: 1 });
  expect(transport.snapshot()).toEqual(committed);
  expect(traffic.map(({ path, cursor }) => [path, cursor])).toEqual([
    ["/v2/session", undefined],
    ["/v2/results", 0],
    ["/v2/results", 1],
    ["/v2/session", undefined],
    ["/v2/results", 2],
  ]);
  expect(log).toHaveLength(2);
  expect(log[0]).toContain('"itemCount":2');
});

it.each([
  [401, null, "InvalidCredentials"],
  [403, null, "InvalidCredentials"],
  [409, null, "SessionRejected"],
  [200, { version: "v2", status: "rejected" }, "SessionRejected"],
  [200, { ...session(0), expiresAt: 1 }, "SessionExpired"],
  [200, { ...session(0), sessionToken: null }, "MalformedResponse"],
  [200, session(0, { ...scope, sourceId: "other-source" }), "WrongSource"],
] as const)(
  "rejects a bad session handshake (%i, %#) before enumeration",
  async (status, body, reason) => {
    const requests: (string | undefined)[] = [];
    const gateway = await fakeGateway((request, response) => {
      requests.push(request.url);
      json(response, body, status);
    });
    const transport = await open(gateway.origin);
    await expectFailure(transport.sync, reason);
    expect(requests).toEqual(["/v2/session"]);
    expect(transport.snapshot()).toEqual({ cursor: 0, records: [] });
  }
);

it.each([
  ["malformed JSON", "MalformedResponse"],
  ["invalid UTF-8", "MalformedResponse"],
  ["wrong version", "MalformedResponse"],
  ["missing fields", "MalformedResponse"],
  ["truncated", "TruncatedResponse"],
  ["session expired", "SessionExpired"],
  ["session rejected", "SessionRejected"],
  ["unavailable", "UnavailableGateway"],
] as const)(
  "keeps the committed checkpoint and replays after page two is %s",
  async (mode, reason) => {
    const cursors: (number | undefined)[] = [];
    let head = 1;
    let fail = false;
    const gateway = await fakeGateway((request, response, { cursor }) => {
      if (request.url === "/v2/session") {
        return json(response, session(head));
      }
      cursors.push(cursor);
      if (cursor === 0) {
        return json(response, page(1));
      }
      if (cursor === 1) {
        return json(response, page(2, [record(2)], true));
      }
      if (!fail) {
        return json(response, page(3));
      }
      switch (mode) {
        case "malformed JSON": {
          return response.end("{broken");
        }
        case "invalid UTF-8": {
          response.writeHead(200, { "content-type": "application/json" });
          return response.end(
            Buffer.from(
              JSON.stringify(
                page(3, [{ ...record(3), content: "fixture-\u00FF" }])
              ),
              "latin1"
            )
          );
        }
        case "wrong version": {
          return json(response, { ...page(3), version: "v1" });
        }
        case "missing fields": {
          return json(response, { ...page(3), nextCursor: undefined });
        }
        case "truncated": {
          return json(response, { ...page(3), truncated: true });
        }
        case "session expired": {
          return json(response, null, 410);
        }
        case "session rejected": {
          return json(response, null, 403);
        }
        case "unavailable": {
          return json(response, payloadCanary, 503);
        }
        default: {
          return response.destroy();
        }
      }
    });
    const transport = await open(gateway.origin, { maxRetries: 1 });
    await run(transport.sync);
    const committed = transport.snapshot();
    head = 3;
    fail = true;
    await expectFailure(transport.sync, reason);
    expect(transport.snapshot()).toEqual(committed);
    fail = false;
    expect(await run(transport.sync)).toEqual({ itemCount: 2, pageCount: 2 });
    expect(
      transport.snapshot().records.map(({ sequence }) => sequence)
    ).toEqual([1, 2, 3]);
    expect(transport.snapshot().cursor).toBe(3);
    expect(cursors).toEqual(
      mode === "unavailable" ? [0, 1, 2, 2, 1, 2] : [0, 1, 2, 1, 2]
    );
  }
);

it("times out reading a stalled body without advancing the cursor", async () => {
  const cursors: (number | undefined)[] = [];
  const gateway = await fakeGateway((request, response, { cursor }) => {
    if (request.url === "/v2/session") {
      return json(response, session(2));
    }
    cursors.push(cursor);
    if (cursor === 0) {
      return json(response, page(1, [record(1)], true));
    }
    response.writeHead(200, { "content-type": "application/json" });
    return response.write("{");
  });
  const transport = await open(gateway.origin, {
    maxRetries: 0,
    timeoutMs: 250,
  });
  await expectFailure(transport.sync, "RequestTimeout");
  expect(cursors).toEqual([0, 1]);
  expect(transport.snapshot()).toEqual({ cursor: 0, records: [] });
});

it("reports a refused loopback connection as an unavailable gateway", async () => {
  const gateway = await fakeGateway((_, response) => json(response, null));
  await gateway.close();
  const transport = await open(gateway.origin, { maxRetries: 0 });
  await expectFailure(transport.sync, "UnavailableGateway");
  expect(transport.snapshot().cursor).toBe(0);
});

it.effect.each([
  [429, true],
  [429, false],
  [503, true],
] as const)(
  "honors HTTP %i Retry-After and the retry cap (recovers: %s)",
  Effect.fnUntraced(function* retryAfter([status, recovers]) {
    const clock = yield* TestClock.testClockWith(Effect.succeed);
    const times: number[] = [];
    const cursors: (number | undefined)[] = [];
    const gateway = yield* Effect.promise(() =>
      fakeGateway((request, response, { cursor }) => {
        times.push(clock.currentTimeMillisUnsafe());
        if (request.url === "/v2/session") {
          return json(response, session(1));
        }
        cursors.push(cursor);
        if (cursors.length === 1 || !recovers) {
          response.setHeader("retry-after", "1");
          return json(response, null, status);
        }
        return json(response, page(1));
      })
    );
    const fixtureOptions = options(gateway.origin);
    const transport = yield* openSyntheticIngestion(approval, {
      ...fixtureOptions,
      limits: {
        ...fixtureOptions.limits,
        maxRetries: 1,
        maxRetryDelayMs: 1500,
        minRequestIntervalMs: 50,
      },
    });
    const pending = yield* transport.sync.pipe(Effect.result, Effect.forkChild);
    for (const delay of [50, 1000]) {
      yield* Effect.promise(() =>
        vi.waitFor(
          () => {
            const { timestamp, sleeps } = clock.stateUnsafe();
            expect(sleeps.some(([end]) => end - timestamp === delay)).toBe(
              true
            );
          },
          { interval: 1 }
        )
      );
      yield* clock.adjust(delay);
    }
    const result = yield* Fiber.join(pending);
    if (recovers) {
      expect(result).toEqual(Result.succeed({ itemCount: 1, pageCount: 1 }));
    } else {
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "PersonalIngestionError", reason: "RateLimited" },
      });
    }
    expect(cursors).toEqual([0, 0]);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(35);
    expect((times[2] ?? 0) - (times[1] ?? 0)).toBeGreaterThanOrEqual(950);
    expect(transport.snapshot().cursor).toBe(recovers ? 1 : 0);
  })
);

it("does not retry earlier than a Retry-After outside the allowed wait", async () => {
  let calls = 0;
  const gateway = await fakeGateway((_, response) => {
    calls += 1;
    response.setHeader("retry-after", "2");
    json(response, null, 429);
  });
  const transport = await open(gateway.origin, { maxRetryDelayMs: 50 });
  await expectFailure(transport.sync, "RateLimited");
  await expectFailure(transport.sync, "RateLimited");
  expect(calls).toBe(1);
});

it("reuses one idempotency key for retries of the same init handshake", async () => {
  const keys: unknown[] = [];
  const gateway = await fakeGateway((request, response) => {
    if (request.url !== "/v2/session") {
      return json(response, page(0, []));
    }
    keys.push(request.headers["idempotency-key"]);
    return keys.length === 1
      ? json(response, null, 503)
      : json(response, session(0));
  });
  const transport = await open(gateway.origin, { maxRetries: 1 });
  expect(await run(transport.sync)).toEqual({ itemCount: 0, pageCount: 1 });
  expect(keys).toHaveLength(2);
  expect(typeof keys[0]).toBe("string");
  expect(keys[0] === keys[1]).toBe(true);
});

it("does not send another request when throttling would outlast the session", async () => {
  let calls = 0;
  const gateway = await fakeGateway((request, response) => {
    calls += 1;
    return json(
      response,
      request.url === "/v2/session"
        ? { ...session(0), expiresAt: Date.now() + 500 }
        : page(0, [])
    );
  });
  const transport = await open(gateway.origin, { minRequestIntervalMs: 1000 });
  await expectFailure(transport.sync, "SessionExpired");
  expect(calls).toBe(1);
  expect(transport.snapshot().cursor).toBe(0);
});

it("does not commit staged history if the page limit is reached", async () => {
  const gateway = await fakeGateway((request, response) =>
    json(
      response,
      request.url === "/v2/session" ? session(2) : page(1, [record(1)], true)
    )
  );
  const transport = await open(gateway.origin, { maxPages: 1 });
  await expectFailure(transport.sync, "PageLimitExceeded");
  expect(transport.snapshot()).toEqual({ cursor: 0, records: [] });
});

it("creates isolated stores for different owners and sources", async () => {
  const gateway = await fakeGateway(
    (request, response, { ownerId, sourceId }) => {
      const binding = { ownerId, sourceId };
      const head = sourceId === scope.sourceId ? 1 : 0;
      if (request.url === "/v2/session") {
        return json(response, session(head, binding));
      }
      return json(
        response,
        page(head, head ? [record(head, binding)] : [], false, binding)
      );
    }
  );
  const left = await open(gateway.origin);
  const anotherOwner = await run(
    openSyntheticIngestion(
      { ...approval, ownerId: "another-owner" },
      options(gateway.origin)
    )
  );
  const anotherSource = await run(
    openSyntheticIngestion(
      { ...approval, sourceId: "another-source" },
      options(gateway.origin)
    )
  );
  await run(left.sync);
  expect(anotherOwner.snapshot()).toEqual({ cursor: 0, records: [] });
  expect(await run(anotherSource.sync)).toEqual({ itemCount: 0, pageCount: 1 });
  expect(anotherSource.snapshot()).toEqual({ cursor: 0, records: [] });
  expect(left.snapshot().cursor).toBe(1);
});

it.each([
  [
    page(2, [record(1), record(2, { ...scope, ownerId: "another-owner" })]),
    "WrongSource",
  ],
  [
    page(2, [record(1), record(2)], false, {
      ...scope,
      sourceId: "another-source",
    }),
    "WrongSource",
  ],
  [
    {
      ...page(2, [record(1), record(2)]),
      items: [record(1), { ...record(2), ownerId: undefined }],
    },
    "MalformedResponse",
  ],
  [page(2, [record(2)]), "IncompleteHistory"],
  [page(2, [record(1), record(1)]), "IncompleteHistory"],
  [page(1, [record(1)]), "IncompleteHistory"],
  [page(0, [], true), "IncompleteHistory"],
] as const)(
  "fails closed on unknown ownership or incomplete history (%#)",
  async (frame, reason) => {
    const gateway = await fakeGateway((request, response) =>
      json(response, request.url === "/v2/session" ? session(2) : frame)
    );
    const transport = await open(gateway.origin);
    await expectFailure(transport.sync, reason);
    expect(transport.snapshot()).toEqual({ cursor: 0, records: [] });
  }
);

it("emits only safe counts and error reasons even with canaries in server frames", async () => {
  let unsafeEnvelope = false;
  const gateway = await fakeGateway((request, response, { cursor }) => {
    if (request.url === "/v2/session") {
      return json(response, session(1));
    }
    if (!unsafeEnvelope) {
      return json(response, page(1));
    }
    return json(response, {
      ...page(cursor ?? 0, []),
      logEnvelope: {
        event: "page",
        itemCount: 0,
        message: [payloadCanary, tokenCanary, credentialCanary],
      },
    });
  });
  const logs: string[] = [];
  const spans: Tracer.NativeSpan[] = [];
  const tracer = Tracer.make({
    span: (spanOptions) => {
      const span = new Tracer.NativeSpan(spanOptions);
      spans.push(span);
      return span;
    },
  });
  const transport = await run(
    openSyntheticIngestion(approval, {
      ...options(gateway.origin),
      logger: createJsonLogger((line) => logs.push(line)),
    })
  );
  const traced = transport.sync.pipe(Effect.withTracer(tracer));
  await run(traced);
  unsafeEnvelope = true;
  const error = await expectFailure(traced, "MalformedResponse");
  expect(logs).toHaveLength(1);
  expect(spans.map(({ name }) => name)).toEqual([
    "personal.ingestion.sync",
    "personal.ingestion.sync",
  ]);
  const output =
    logs.join("") +
    JSON.stringify(error) +
    inspect([error, ...spans], { depth: 8, showHidden: true });
  for (const canary of [
    payloadCanary,
    credentialCanary,
    tokenCanary,
    sessionCanary,
  ]) {
    expect(output.includes(canary)).toBe(false);
  }
  expect(transport.snapshot().cursor).toBe(1);
});

it("does not open non-loopback clients or follow gateway redirects", async () => {
  const makeFetch = vi.fn(() => fetch);
  await expectFailure(
    openSyntheticIngestion(approval, {
      ...options("http://localhost:12345"),
      makeFetch,
    }),
    "InvalidConfiguration"
  );
  await expectFailure(
    openSyntheticIngestion(approval, {
      ...options("http://127.0.0.1:12345"),
      limits: { maxRetries: -1 },
      makeFetch,
    }),
    "InvalidConfiguration"
  );
  expect(makeFetch).not.toHaveBeenCalled();

  let redirectedCalls = 0;
  const target = await fakeGateway((_, response) => {
    redirectedCalls += 1;
    json(response, null);
  });
  const gateway = await fakeGateway((_, response) => {
    response.writeHead(307, { location: target.origin });
    response.end();
  });
  const transport = await open(gateway.origin);
  await expectFailure(transport.sync, "RequestRejected");
  expect(redirectedCalls).toBe(0);
});

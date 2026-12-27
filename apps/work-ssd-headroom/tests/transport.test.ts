// @effect-diagnostics asyncFunction:off -- Promise transport fixtures and runner assertions.
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { main } from "../src/main.ts";
import { run } from "../src/monitor.ts";
import { makeMonitor } from "../src/transport.ts";
import type { Send } from "../src/transport.ts";

const now = 3_700_000;
const notifyUrl = "https://broker.example.invalid/private-topic";
const reply = (status: number, body = "") => ({ body, status });
const store = JSON.stringify({
  data: { "alarm-v1.json": "null", bridge: "retained" },
  metadata: { resourceVersion: "42" },
});
const fixture = () => {
  let token = "first-token";
  let ca = "first-ca";
  const readCredential = vi.fn(async (path: string) =>
    path.endsWith("/token") ? `${token}\n` : ca
  );
  const send = vi.fn<Send>(async (url) => {
    if (url.hostname === "kubernetes.default.svc") {
      return reply(200, store);
    }
    if (url.hostname === "victoriametrics.agents.svc") {
      return reply(
        200,
        '{"status":"success","data":{"resultType":"matrix","result":[]}}'
      );
    }
    return reply(200);
  });
  const options = { clock: () => now, notifyUrl, readCredential, send };
  const program = makeMonitor(options).pipe(Effect.flatMap(run));
  return {
    options,
    program,
    rotate: () => {
      token = "current-token";
      ca = "current-ca";
    },
    send,
  };
};

describe("in-cluster state store", () => {
  it("takes a fresh token and CA each run and only sends them to the exact API object", async () => {
    const { options, program, rotate, send } = fixture();
    await Effect.runPromise(program);
    rotate();
    await Effect.runPromise(program);
    const tokenPath = "/var/run/secrets/kubernetes.io/serviceaccount/token";
    const caPath = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt";
    expect(options.readCredential.mock.calls).toEqual([
      [tokenPath],
      [caPath],
      [tokenPath],
      [caPath],
    ]);
    const [get, metrics, post, patch] = send.mock.calls.slice(4);
    const stateUrl =
      "https://kubernetes.default.svc/api/v1/namespaces/agents/configmaps/work-ssd-headroom-state";
    expect(get).toEqual([
      new URL(stateUrl),
      {
        ca: "current-ca",
        headers: { authorization: "Bearer current-token" },
        method: "GET",
        readBody: true,
      },
    ]);
    expect(metrics?.[0].origin).toBe("http://victoriametrics.agents.svc:8428");
    expect(metrics?.[0].searchParams.get("time")).toBe("3700");
    expect(metrics?.[1]).not.toHaveProperty("ca");
    expect(metrics?.[1]).not.toHaveProperty("headers");
    expect(post?.[0].href).toBe(notifyUrl);
    expect(post?.[1]).not.toHaveProperty("ca");
    expect(post?.[1].headers).not.toHaveProperty("authorization");
    expect(patch?.[0].href).toBe(stateUrl);
    expect(patch?.[1]).toMatchObject({
      ca: "current-ca",
      headers: {
        authorization: "Bearer current-token",
        "content-type": "application/merge-patch+json",
      },
      method: "PATCH",
    });
    expect(JSON.parse(patch?.[1].body ?? "")).toEqual({
      data: {
        "alarm-v1.json":
          '{"lastKnown":null,"notifiedAt":3700000,"status":"unknown"}',
      },
      metadata: { resourceVersion: "42" },
    });
  });

  it.each([
    [404, "state-missing"],
    [401, "state-unauthorized"],
    [403, "state-unauthorized"],
    [200, "state-invalid"],
  ])(
    "stops before querying or publishing on GET status %d with no state",
    async (status, error) => {
      const { program, send } = fixture();
      send.mockResolvedValueOnce(reply(status, "{}"));
      await expect(Effect.runPromise(program)).rejects.toBe(error);
      expect(send).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [404, "state-missing"],
    [409, "state-conflict"],
    [403, "state-unauthorized"],
  ])("does not blind-write after PATCH status %d", async (status, error) => {
    const { program, send } = fixture();
    send
      .mockResolvedValueOnce(reply(200, store))
      .mockResolvedValueOnce(reply(200, "{}"))
      .mockResolvedValueOnce(reply(200))
      .mockResolvedValueOnce(reply(status));
    await expect(Effect.runPromise(program)).rejects.toBe(error);
    expect(send.mock.calls.map(([, options]) => options.method)).toEqual([
      "GET",
      "GET",
      "POST",
      "PATCH",
    ]);
    await expect(Effect.runPromise(program)).resolves.toEqual({
      notified: true,
      status: "unknown",
    });
    expect(send.mock.calls.map(([, options]) => options.method)).toEqual([
      "GET",
      "GET",
      "POST",
      "PATCH",
      "GET",
      "GET",
      "POST",
      "PATCH",
    ]);
  });

  it("does not connect with a missing projected CA", async () => {
    const { options, program, send } = fixture();
    options.readCredential
      .mockResolvedValueOnce("token")
      .mockResolvedValueOnce("");
    await expect(Effect.runPromise(program)).rejects.toBe("credentials");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("broker delivery and logs", () => {
  it("retries transient delivery only twice without writing state or logging the body or destination", async () => {
    const { options, send } = fixture();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    send
      .mockResolvedValueOnce(reply(200, store))
      .mockResolvedValueOnce(reply(200, "{}"));
    send.mockRejectedValue(new Error(`transport error at ${notifyUrl}`));
    try {
      const exitCode = Effect.runPromise(
        Effect.gen(function* advanceRetries() {
          const running = yield* Effect.forkChild(main(options));
          yield* TestClock.adjust("2 seconds");
          return yield* Fiber.join(running);
        }).pipe(Effect.provide(TestClock.layer()))
      );
      await expect(exitCode).resolves.toBe(1);
      expect(send.mock.calls.map(([, request]) => request.method)).toEqual([
        "GET",
        "GET",
        "POST",
        "POST",
        "POST",
      ]);
      expect(send.mock.calls[2]?.[1].body).toBe(
        "Work SSD headroom cannot be verified. Check monitoring before starting heavy work."
      );
      expect(error.mock.calls).toEqual([["SSD headroom failed:", "delivery"]]);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("does not follow broker redirects or mark delivery", async () => {
    const { program, send } = fixture();
    send
      .mockResolvedValueOnce(reply(200, store))
      .mockResolvedValueOnce(reply(200, "{}"))
      .mockResolvedValueOnce(reply(307, notifyUrl));
    await expect(Effect.runPromise(program)).rejects.toBe("delivery-rejected");
    expect(send.mock.calls.map(([, options]) => options.method)).toEqual([
      "GET",
      "GET",
      "POST",
    ]);
  });

  it("rejects an insecure destination before reading credentials", async () => {
    const { options, send } = fixture();
    await expect(
      Effect.runPromise(
        makeMonitor({ ...options, notifyUrl: "http://broker.example.invalid" })
      )
    ).rejects.toBe("configuration");
    expect(options.readCredential).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

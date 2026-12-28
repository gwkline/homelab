// @effect-diagnostics asyncFunction:off
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { PassThrough, Readable } from "node:stream";

import { ConfigProvider, Layer } from "effect";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { gatewayRoutes } from "./gateway/app.ts";
import { GatewayConfigLive } from "./gateway/config.ts";
import { GpuClassifierLive } from "./gateway/gpu.ts";

const gpu = vi.hoisted(() =>
  vi.fn<
    (
      options: RequestOptions,
      onResponse: (response: IncomingMessage) => void
    ) => ClientRequest
  >()
);
vi.mock("node:https", () => ({ request: gpu }));

const suffix = ".ts.net";
const peer = {
  GPU_CLASSIFIER_ADDRESS: "100.100.100.100",
  GPU_CLASSIFIER_HOSTNAME: `example.tailnet${suffix}`,
};
const version = "test-version";
const sent = {
  from: "fake@example.com",
  snippet: "hello",
  subject: "synthetic",
};
const good = {
  device: "cuda:0",
  label: "archive",
  model_version: version,
  probabilities: { archive: 0.95996, "mark-read": 0.02, respond: 0.02004 },
};
const classical = {
  label: "respond",
  latency_ms: 1.2,
  model_version: version,
  probabilities: { archive: 0.1, "mark-read": 0.2, respond: 0.7 },
};
const cpu = { ...classical, inference_device: "cpu" };
const ready = { model_version: version, neural: true, ok: true };
const worker = vi.fn<typeof fetch>();
const log = vi.fn();
const disposals: (() => Promise<void>)[] = [];

const openApp = (env: NodeJS.ProcessEnv = peer) => {
  const { handler, dispose } = HttpRouter.toWebHandler(
    gatewayRoutes.pipe(
      Layer.provide([
        GatewayConfigLive.pipe(
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord(env, { preserveEmptyStrings: true })
            )
          )
        ),
        GpuClassifierLive,
        FetchHttpClient.layer.pipe(
          Layer.provide([
            Layer.succeed(FetchHttpClient.Fetch, worker),
            Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" }),
          ])
        ),
        HttpServer.layerServices,
      ])
    ),
    { disableLogger: true }
  );
  disposals.push(dispose);
  return (path: string, init?: RequestInit) =>
    handler(new Request(new URL(path, "http://localhost"), init));
};

const post = (app: ReturnType<typeof openApp>, body: unknown = sent) =>
  app("/predict", {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

const mockReply = (body: string, statusCode = 200) => {
  const response = Object.assign(
    Readable.from([Buffer.from(body)], { objectMode: false }),
    { statusCode }
  );
  const end = vi.fn();
  gpu.mockImplementation((_options, onResponse) => {
    const req = {
      end: end.mockImplementation(
        onResponse.bind(undefined, response as unknown as IncomingMessage)
      ),
      once: vi.fn(),
    };
    return req as unknown as ClientRequest;
  });
  return { end, response };
};

beforeEach(() => {
  gpu.mockReset();
  worker
    .mockReset()
    .mockImplementation((url) =>
      Promise.resolve(
        Response.json(String(url).endsWith("/readyz") ? ready : cpu)
      )
    );
  log.mockReset();
  vi.spyOn(console, "warn").mockImplementation(log);
});

afterEach(async () => {
  await Promise.all(disposals.splice(0).map((dispose) => dispose()));
  vi.restoreAllMocks();
});

describe("Effect classifier gateway", () => {
  it("keeps health independent of worker readiness", async () => {
    const app = openApp();
    const res = await app("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(worker).not.toHaveBeenCalled();
  });

  it.each([
    ["unreachable", () => Promise.reject(new Error("could not connect"))],
    [
      "not ready",
      () => Promise.resolve(Response.json({ ok: false }, { status: 503 })),
    ],
    [
      "non-200 success",
      () => Promise.resolve(Response.json(ready, { status: 202 })),
    ],
    [
      "invalid readiness",
      () => Promise.resolve(Response.json({ ...ready, neural: "yes" })),
    ],
  ])(
    "reports not ready and skips inference when the worker is %s",
    async (_name, respond) => {
      worker.mockImplementation(respond);
      const app = openApp();
      const readiness = await app("/readyz");
      expect(readiness.status).toBe(503);
      expect(await readiness.json()).toEqual({ ok: false });
      const prediction = await post(app);
      expect(prediction.status).toBe(503);
      expect(await prediction.json()).toEqual({ detail: "model not loaded" });
      expect(worker.mock.calls.map(([url]) => String(url))).toEqual([
        "http://127.0.0.1:8081/readyz",
        "http://127.0.0.1:8081/readyz",
      ]);
      expect(gpu).not.toHaveBeenCalled();
    }
  );

  it.each([
    [true, peer, "GPU preferred · CPU fallback"],
    [true, { GPU_CLASSIFIER_ADDRESS: peer.GPU_CLASSIFIER_ADDRESS }, "cpu"],
    [false, peer, "cpu"],
  ])(
    "reports ready with the appropriate inference device",
    async (neural, env, device) => {
      worker.mockResolvedValueOnce(Response.json({ ...ready, neural }));
      const res = await openApp(env)("/readyz");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        inference_device: device,
        model_version: version,
        ok: true,
      });
      expect(gpu).not.toHaveBeenCalled();
    }
  );

  it.each([
    { from: "", snippet: "", subject: "" },
    { from_: "", snippet: "", subject: "" },
    { from: "" },
  ])(
    "defaults omitted text and forwards the classical prediction unchanged",
    async (body) => {
      worker.mockResolvedValueOnce(Response.json({ ...ready, neural: false }));
      worker.mockResolvedValueOnce(Response.json(classical));
      const res = await post(
        openApp({ ...peer, WORKER_URL: "http://127.0.0.1:9876" }),
        body
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(classical);
      expect(worker.mock.calls.map(([url]) => String(url))).toEqual([
        "http://127.0.0.1:9876/readyz",
        "http://127.0.0.1:9876/predict",
      ]);
      expect(worker.mock.calls[1]?.[1]).toMatchObject({
        body: Buffer.from(
          JSON.stringify({ from: "", snippet: "", subject: "" })
        ),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(gpu).not.toHaveBeenCalled();
    }
  );

  it("rejects invalid fields with the 422 validation contract", async () => {
    const res = await post(openApp(), { snippet: 1, subject: null });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: expect.arrayContaining([
        {
          input: { snippet: 1, subject: null },
          loc: ["body", "from"],
          msg: "Field required",
          type: "missing",
        },
        {
          input: 1,
          loc: ["body", "snippet"],
          msg: "Input should be a valid string",
          type: "string_type",
        },
        {
          input: null,
          loc: ["body", "subject"],
          msg: "Input should be a valid string",
          type: "string_type",
        },
      ]),
    });
    expect(worker).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON without calling the worker", async () => {
    const res = await openApp()("/predict", {
      body: "{",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      detail: [{ type: "json_invalid" }],
    });
    expect(worker).not.toHaveBeenCalled();
  });

  it("returns the neural worker's CPU prediction without a configured GPU", async () => {
    const res = await post(openApp({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(cpu);
    expect(gpu).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("treats empty environment settings as absent", async () => {
    const res = await post(
      openApp({ ...peer, GPU_CLASSIFIER_HOSTNAME: "", WORKER_URL: "" })
    );
    expect(await res.json()).toEqual(cpu);
    expect(String(worker.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:8081/readyz"
    );
    expect(gpu).not.toHaveBeenCalled();
  });

  it("strips the worker URL's trailing slash and rejects redirects", async () => {
    const res = await openApp({ WORKER_URL: "http://worker.test/" })("/readyz");
    expect(res.status).toBe(200);
    expect(worker).toHaveBeenCalledWith(
      new URL("http://worker.test/readyz"),
      expect.objectContaining({ redirect: "error" })
    );
  });

  it.each([
    [503, { detail: "model not loaded" }],
    [500, "Internal Server Error"],
  ])(
    "handles a worker prediction error with status %s",
    async (status, body) => {
      worker.mockResolvedValueOnce(Response.json(ready));
      worker.mockResolvedValueOnce(
        Response.json({ ignored: true }, { status })
      );
      const res = await post(openApp({}));
      expect(res.status).toBe(status);
      expect(
        await (typeof body === "string" ? res.text() : res.json())
      ).toEqual(body);
    }
  );
});

describe("tailnet GPU failover", () => {
  it("uses the pinned IP, validates TLS for the hostname, and rounds a valid GPU reply", async () => {
    const { end, response } = mockReply(
      JSON.stringify({ ...good, extra: true })
    );
    const res = await post(openApp());
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result).toEqual({
      inference_device: "cuda:0",
      label: "archive",
      latency_ms: expect.any(Number),
      model_version: version,
      probabilities: { archive: 0.96, "mark-read": 0.02, respond: 0.02 },
    });
    expect(result.latency_ms * 10).toBeCloseTo(
      Math.round(result.latency_ms * 10)
    );
    expect(gpu).toHaveBeenCalledOnce();
    expect(gpu).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: {
          "Content-Length": Buffer.byteLength(JSON.stringify(sent)),
          "Content-Type": "application/json",
          Host: `${peer.GPU_CLASSIFIER_HOSTNAME}:8443`,
        },
        host: peer.GPU_CLASSIFIER_ADDRESS,
        method: "POST",
        path: "/predict",
        port: 8443,
        rejectUnauthorized: true,
        servername: peer.GPU_CLASSIFIER_HOSTNAME,
      }),
      expect.any(Function)
    );
    expect(JSON.parse(end.mock.calls[0]?.[0])).toEqual(sent);
    expect(response.destroyed).toBe(true);
    expect(worker).toHaveBeenCalledOnce();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong version", JSON.stringify({ ...good, model_version: "other" }), 200],
    ["wrong device", JSON.stringify({ ...good, device: "cpu" }), 200],
    ["unknown label", JSON.stringify({ ...good, label: "bogus" }), 200],
    ["NaN probability", JSON.stringify(good).replace("0.95996", "NaN"), 200],
    [
      "infinite probability",
      JSON.stringify(good).replace("0.95996", "1e400"),
      200,
    ],
    [
      "boolean probability",
      JSON.stringify({
        ...good,
        probabilities: { ...good.probabilities, archive: true },
      }),
      200,
    ],
    [
      "out-of-range probability",
      JSON.stringify({
        ...good,
        probabilities: { archive: 1.01, "mark-read": 0, respond: -0.01 },
      }),
      200,
    ],
    [
      "missing probability",
      JSON.stringify({
        ...good,
        probabilities: { archive: 0.98, respond: 0.02 },
      }),
      200,
    ],
    [
      "extra probability",
      JSON.stringify({
        ...good,
        probabilities: { ...good.probabilities, other: 0 },
      }),
      200,
    ],
    [
      "probabilities that do not sum to one",
      JSON.stringify({
        ...good,
        probabilities: { archive: 0.2, "mark-read": 0.3, respond: 0.1 },
      }),
      200,
    ],
    ["empty response", "", 200],
    ["malformed JSON", "unexpected content", 200],
    ["oversized response", JSON.stringify(good).padEnd(65_537), 200],
    ["HTTP 503", JSON.stringify(good), 503],
  ])(
    "falls back to CPU and closes the connection on %s",
    async (_name, body, status) => {
      const { response } = mockReply(body, status);
      const res = await post(openApp());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(cpu);
      expect(response.destroyed).toBe(true);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
          /^GPU classifier unavailable \([A-Za-z]+\); using CPU$/u
        )
      );
    }
  );

  it.each([
    { ...peer, GPU_CLASSIFIER_ADDRESS: "192.168.1.1" },
    { ...peer, GPU_CLASSIFIER_ADDRESS: "100.128.0.1" },
    { ...peer, GPU_CLASSIFIER_ADDRESS: "::ffff:100.100.100.100" },
    { ...peer, GPU_CLASSIFIER_HOSTNAME: "example.com" },
    { ...peer, GPU_CLASSIFIER_HOSTNAME: `exámple${suffix}` },
    { ...peer, GPU_CLASSIFIER_HOSTNAME: `example${suffix}\n` },
  ])("never connects with an invalid address or hostname", async (env) => {
    const res = await post(openApp(env));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(cpu);
    expect(gpu).not.toHaveBeenCalled();
  });

  it("logs only the error name on TLS failure", async () => {
    gpu.mockImplementation(() => {
      throw new TypeError("private TLS error text");
    });
    const res = await post(openApp());
    expect(await res.json()).toEqual(cpu);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "GPU classifier unavailable (TypeError); using CPU"
    );
  });

  it("falls back when the GPU response stream fails", async () => {
    const stream = Object.assign(new PassThrough(), { statusCode: 200 });
    gpu.mockImplementation(
      (_options, onResponse) =>
        ({
          end: () => {
            onResponse(stream as unknown as IncomingMessage);
            stream.destroy(new TypeError("private response error text"));
          },
          once: vi.fn(),
        }) as unknown as ClientRequest
    );
    const res = await post(openApp());
    expect(await res.json()).toEqual(cpu);
    expect(stream.listenerCount("data")).toBe(0);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "GPU classifier unavailable (TypeError); using CPU"
    );
  });

  it.each([false, true])(
    "aborts the GPU request and falls back after three seconds (streaming: %s)",
    async (streaming) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const started = Promise.withResolvers<AbortSignal | undefined>();
        const stream = Object.assign(new PassThrough(), { statusCode: 200 });
        gpu.mockImplementation((options, onResponse) => {
          const end = () => {
            if (streaming) {
              onResponse(stream as unknown as IncomingMessage);
            }
            started.resolve(options.signal ?? undefined);
          };
          return { end, once: vi.fn() } as unknown as ClientRequest;
        });
        const response = post(openApp());
        const signal = await started.promise;
        await vi.advanceTimersByTimeAsync(2999);
        expect(signal?.aborted).toBe(false);
        expect(worker).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        const result = await response;
        expect(await result.json()).toEqual(cpu);
        expect(signal?.aborted).toBe(true);
        if (streaming) {
          expect(stream.destroyed).toBe(true);
          expect(stream.listenerCount("data")).toBe(0);
        }
        expect(log).toHaveBeenCalledExactlyOnceWith(
          "GPU classifier unavailable (TimeoutError); using CPU"
        );
      } finally {
        vi.useRealTimers();
      }
    }
  );
});

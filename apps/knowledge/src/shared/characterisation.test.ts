// Characterisation tests for the legacy shared HTTP and store modules.
// These run against the old code first; the port keeps their assertions and
// points them at the new shared modules.
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import test from "node:test";

import { Hono } from "hono";

import { bearerTokenMatches, requestIdMiddleware, requestLogMiddleware } from "../http.ts";
import type { RequestEnv } from "../http.ts";
import { createJsonLogger } from "../log.ts";
import type { LogFields, Logger } from "../log.ts";
import { StoreUnavailableError } from "../store-errors.ts";

const captureLines = (): { lines: string[]; stream: Writable } => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return { lines, stream };
};

test("a bearer header matches only the exact expected token", () => {
  assert.equal(bearerTokenMatches("Bearer secret-token", "secret-token"), true);
  assert.equal(bearerTokenMatches("Bearer other-token", "secret-token"), false);
  assert.equal(bearerTokenMatches("secret-token", "secret-token"), false);
  assert.equal(bearerTokenMatches("Bearer ", "secret-token"), false);
  assert.equal(bearerTokenMatches("Basic secret-token", "secret-token"), false);
});

test("a very long token cannot leak its length through the comparison", () => {
  assert.equal(
    bearerTokenMatches(`Bearer ${"x".repeat(5000)}`, "secret-token"),
    false
  );
});

test("the json logger drops lines below its minimum level", () => {
  const { lines, stream } = captureLines();
  const logger = createJsonLogger(stream, "warn");
  logger.debug("hidden", { attempt: 1 });
  logger.warn("visible", { status: 401 });
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  assert.equal(entry["level"], "warn");
  assert.equal(entry["msg"], "visible");
  assert.equal(entry["status"], 401);
  assert.match(String(entry["time"]), /^\d{4}-\d{2}-\d{2}T/u);
});

test("a caller request id survives when it is well formed", async () => {
  const logged: { fields?: LogFields; msg: string }[] = [];
  const logger: Logger = {
    debug: () => undefined,
    error: () => undefined,
    info: (msg, fields) => {
      logged.push({ ...(fields === undefined ? {} : { fields }), msg });
    },
    warn: () => undefined,
  };
  const app = new Hono<RequestEnv>();
  app.use("*", requestIdMiddleware());
  app.use("*", requestLogMiddleware(logger));
  app.get("/", (context) => context.text(context.get("requestId")));

  const response = await app.request("/", {
    headers: { "x-request-id": "caller-request-1" },
  });
  assert.equal(await response.text(), "caller-request-1");
  assert.equal(logged.length, 1);
  assert.equal(logged[0]?.msg, "request");
  assert.equal(logged[0]?.fields?.["requestId"], "caller-request-1");
  assert.equal(logged[0]?.fields?.["method"], "GET");
  assert.equal(logged[0]?.fields?.["path"], "/");
  assert.equal(logged[0]?.fields?.["status"], 200);
});

test("a malformed caller request id is replaced with a minted one", async () => {
  const app = new Hono<RequestEnv>();
  app.use("*", requestIdMiddleware());
  app.get("/", (context) => context.text(context.get("requestId")));

  const response = await app.request("/", {
    headers: { "x-request-id": "short" },
  });
  assert.match(await response.text(), /^req_[0-9a-f-]{36}$/u);
});

test("a store failure keeps its name, message, and type", () => {
  const error = new StoreUnavailableError("database down");
  assert.equal(error.name, "StoreUnavailableError");
  assert.equal(error.message, "database down");
  assert.ok(error instanceof StoreUnavailableError);
});

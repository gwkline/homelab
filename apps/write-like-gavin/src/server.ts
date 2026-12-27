// @effect-diagnostics asyncFunction:off -- Node HTTP adapter and body stream
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

import { RewriteError, RewriteRequestSchema } from "./rewrite.ts";
import type { createRewriter, RewriteRequest } from "./rewrite.ts";

const MAX_BODY_BYTES = 64 * 1024;

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json",
  });
  response.end(JSON.stringify(value));
};

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) {
      throw new TypeError("Unexpected body chunk");
    }
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      request.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
};

interface ServerDependencies {
  token: string;
  ready: () => Promise<boolean>;
  rewrite: ReturnType<typeof createRewriter>;
}

export const createRewriteServer = ({
  token,
  ready,
  rewrite,
}: ServerDependencies) => {
  const expected = Buffer.from(`Bearer ${token}`);

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method === "GET" && request.url === "/healthz") {
      json(response, 200, { status: "ok" });
      return;
    }
    if (request.method === "GET" && request.url === "/readyz") {
      const available = await ready();
      json(response, available ? 200 : 503, {
        status: available ? "ok" : "unavailable",
      });
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/rewrite") {
      json(response, 404, { error: "Not found" });
      return;
    }
    const supplied = Buffer.from(request.headers.authorization ?? "");
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      response.setHeader("www-authenticate", "Bearer");
      json(response, 401, { error: "Unauthorized" });
      return;
    }
    if (
      request.headers["content-type"]?.split(";")[0]?.trim() !==
      "application/json"
    ) {
      json(response, 415, { error: "Expected application/json" });
      return;
    }
    let input: RewriteRequest;
    try {
      const body = await readBody(request);
      if (body === undefined) {
        json(response, 413, { error: "Request body exceeds limit" });
        return;
      }
      input = Schema.decodeUnknownSync(RewriteRequestSchema, {
        onExcessProperty: "error",
      })(body);
    } catch {
      json(response, 400, { error: "Invalid rewrite request" });
      return;
    }
    try {
      json(response, 200, await rewrite(input));
    } catch (error) {
      if (error instanceof RewriteError) {
        json(response, error.status, { error: error.message });
        return;
      }
      throw error;
    }
  };

  const handleSafely = async (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    try {
      await handle(request, response);
    } catch {
      if (response.headersSent) {
        response.destroy();
      } else {
        json(response, 500, { error: "Internal error" });
      }
    }
  };
  return createServer((request, response) => {
    void handleSafely(request, response);
  });
};

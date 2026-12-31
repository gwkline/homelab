// @effect-diagnostics asyncFunction:off
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { decodeSwitch, encode } from "./training-outcomes.ts";

export const syntheticServing = (pausePromotion = true) => {
  let holdSwitch: (() => void) | undefined;
  const state = {
    failReadback: true,
    unhealthy: false,
    get holdSwitch() {
      return holdSwitch;
    },
    mutations: new Array<string>(),
    version: "mock-v1",
  };
  const compensated = new Set<string>();
  const handleRequest = async (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    if (request.url === "/readyz") {
      if (state.unhealthy && state.version === "mock-v2") {
        response.writeHead(503).end();
        return;
      }
      const model_version =
        state.version === "mock-v2" && state.failReadback
          ? "different-v2"
          : state.version;
      response.setHeader("content-type", "application/json");
      response.end(encode({ model_version, ok: true }));
      return;
    }
    if (
      request.url !== "/switch" ||
      request.headers.authorization !== "Bearer synthetic" ||
      !request.headers["idempotency-key"]
    ) {
      response.writeHead(403).end();
      return;
    }
    const raw = [];
    for await (const chunk of request) {
      raw.push(Buffer.from(chunk));
    }
    const { expectedVersion, targetVersion } = decodeSwitch(
      Buffer.concat(raw).toString()
    );
    const key = String(request.headers["idempotency-key"]);
    if (compensated.has(key)) {
      response.writeHead(204).end();
      return;
    }
    if (state.version !== expectedVersion) {
      response.writeHead(409).end();
      return;
    }
    state.mutations.push(targetVersion);
    state.version = targetVersion;
    if (pausePromotion && !state.failReadback && targetVersion === "mock-v2") {
      await new Promise<void>((resolve) => {
        holdSwitch = resolve;
      });
      holdSwitch = undefined;
    }
    if (key.endsWith("-rollback")) {
      compensated.add(key);
    }
    response.writeHead(204).end();
  };
  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });
  return Object.assign(state, {
    rememberCompensation: (operationId: string) =>
      compensated.add(`${operationId}-rollback`),
    server,
  });
};

import { Buffer } from "node:buffer";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { Effect } from "effect";

export const fixtureIdentity = {
  adapterId: "openai-loopback",
  adapterVersion: "1",
  modelId: "fixture",
  modelVersion: "1",
  provider: "local-fixture",
} as const;

interface PostedRequest {
  readonly headers: IncomingHttpHeaders;
  readonly path: string | undefined;
  readonly body: string;
}

const startFixture = () => {
  const posted: PostedRequest[] = [];
  const closedEarly: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("end", () => {
      const body = Buffer.concat(chunks).toString("utf-8");
      posted.push({ headers: request.headers, path: request.url, body });
      response.once("close", () => {
        if (!response.writableEnded) {
          closedEarly.push(body);
        }
      });
      if (body.includes("synthetic: redirect")) {
        response.writeHead(307, {
          Location: "http://192.0.2.1/v1/chat/completions",
        });
        response.end();
      } else if (body.includes("synthetic: delay")) {
        response.write('{"choices":[');
      } else if (body.includes("synthetic: malformed")) {
        response.end('{"choices":[');
      } else if (body.includes("synthetic: missing-content")) {
        response.end('{"choices":[{"message":{},"finish_reason":"stop"}]}');
      } else if (body.includes("synthetic: http-error")) {
        response.writeHead(503);
        response.end("synthetic-private-error-body");
      } else if (body.includes("synthetic: oversized")) {
        response.write("é".repeat(12_000));
      } else {
        const content = body.includes("synthetic: json")
          ? '{"color":"cobalt"}'
          : "cobalt-asteroid";
        response.end(
          JSON.stringify({
            choices: [
              {
                message: { content },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 2 },
          })
        );
      }
    });
  });
  return new Promise<{
    origin: string;
    port: number;
    posted: PostedRequest[];
    closedEarly: string[];
    close: () => Promise<void>;
  }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("expected an ephemeral loopback port"));
        return;
      }
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        port: address.port,
        posted,
        closedEarly,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
};

export const httpFixture = Effect.acquireRelease(
  Effect.promise(startFixture),
  (fixture) => Effect.promise(fixture.close)
);

import { createServer } from "node:http";
import type { Server } from "node:http";

import { Effect } from "effect";
import type { Scope } from "effect";

export interface FakeRequest {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: string;
  readonly url: string;
}

export interface FakeAnswer {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status: number;
}

export interface FakeGitHubServer {
  readonly answers: FakeAnswer[];
  readonly close: Effect.Effect<void>;
  readonly port: number;
  readonly requests: FakeRequest[];
}

const headerRecord = (
  input: Readonly<Record<string, string | string[] | undefined>>
): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
};

// An in-process GitHub API: real sockets and real headers, scripted
// answers served in order with the last repeating, like the collector's
// fake. The tests assert what arrived on the wire, not what the client
// intended.
export const startFakeGitHub = (): Effect.Effect<
  FakeGitHubServer,
  never,
  Scope.Scope
> =>
  Effect.suspend(() => {
    const requests: FakeRequest[] = [];
    const answers: FakeAnswer[] = [];
    let served = 0;
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on("end", () => {
        requests.push({
          body: Buffer.concat(chunks).toString("utf-8"),
          headers: headerRecord(req.headers),
          method: req.method ?? "GET",
          url: req.url ?? "",
        });
        const answer = answers[Math.min(served, answers.length - 1)];
        served += 1;
        if (answer === undefined) {
          res.writeHead(500).end("{}");
          return;
        }
        res.writeHead(answer.status, {
          "content-type": "application/json",
          ...answer.headers,
        });
        res.end(answer.body ?? "");
      });
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeGitHubServer>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              const port =
                typeof address === "object" && address !== null
                  ? address.port
                  : 0;
              resolve({
                answers,
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                port,
                requests,
              });
            });
          })
      ),
      (api) => api.close
    );
  });

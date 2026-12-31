// The integration suite's Kubernetes API server. It serves the real
// list-and-watch wire format over a loopback socket, so every kind's decoder
// and the shared watch machinery run unmodified. It binds 127.0.0.1 only:
// the suite names the endpoint it talks to and never reads an ambient
// kubeconfig, the same guard scenarios.ts applies to the kind cluster it
// walks.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";

import { Effect } from "effect";
import type { Scope } from "effect";

import { initialLines } from "../watch-list.ts";

export interface KindApi {
  readonly close: Effect.Effect<null>;
  readonly port: number;
  // Every request this run made, in order, so a test can prove the kind's
  // own path was listed and watched rather than some other route.
  readonly requests: readonly string[];
}

const respond = (
  response: ServerResponse,
  status: number,
  body: unknown
): void => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

// A watch line is the API's own NDJSON envelope. The server follows every
// snapshot with one modify and one delete of the same object, which is
// enough to prove each kind's event path without a second fixture that
// could drift from the first.
const watchLines = (items: readonly unknown[]): string =>
  [
    ...items.map((object) => ({ object, type: "MODIFIED" })),
    ...items.map((object) => ({ object, type: "DELETED" })),
  ]
    .map((envelope) => `${JSON.stringify(envelope)}\n`)
    .join("");

export const startKindApi = (
  itemsByPath: ReadonlyMap<string, readonly unknown[]>
): Effect.Effect<KindApi, never, Scope.Scope> =>
  Effect.suspend(() => {
    const requests: string[] = [];
    const server: Server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://fixture");
      requests.push(`${url.pathname}${url.search}`);
      const items = itemsByPath.get(url.pathname);
      if (items === undefined) {
        respond(response, 404, { kind: "Status", status: "Failure" });
        return;
      }
      if (url.searchParams.get("watch") === "true") {
        response.writeHead(200, { "content-type": "application/json" });
        const initial = initialLines(
          JSON.stringify({ items, metadata: { resourceVersion: "1" } })
        );
        response.end(`${initial.join("\n")}\n${watchLines(items)}`);
        return;
      }
      respond(response, 200, {
        apiVersion: "v1",
        items,
        kind: "List",
        metadata: { resourceVersion: "1" },
      });
    });
    const listening = Effect.callback<KindApi>((resume) => {
      server.once("error", (error) => resume(Effect.die(error)));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port =
          typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({
            close: Effect.callback<null>((closed) => {
              server.close(() => {
                closed(Effect.succeed(null));
              });
            }),
            port,
            requests,
          })
        );
      });
    });
    return Effect.acquireRelease(listening, (api) => api.close);
  });

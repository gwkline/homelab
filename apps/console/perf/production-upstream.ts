import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";

const send = (response: ServerResponse, body: unknown) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

export const makeUpstream = (): Server =>
  createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    if (url.pathname === "/api/v1/nodes" || url.pathname === "/api/v1/pods") {
      if (url.searchParams.has("watch")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.write("");
        return;
      }
      send(response, { items: [], metadata: { resourceVersion: "1" } });
      return;
    }
    if (url.pathname === "/api/v1/query") {
      send(response, {
        data: { result: [], resultType: "vector" },
        status: "success",
      });
      return;
    }
    if (url.pathname === "/api/v1/query_range") {
      send(response, {
        data: { result: [], resultType: "matrix" },
        status: "success",
      });
      return;
    }
    response.writeHead(404);
    response.end();
  });

export const listen = (upstream: Server): Promise<number | null> =>
  new Promise((resolve) => {
    upstream.listen(0, "127.0.0.1", () => {
      const address = upstream.address();
      resolve(
        address === null || typeof address === "string" ? null : address.port
      );
    });
    upstream.once("error", () => resolve(null));
  });

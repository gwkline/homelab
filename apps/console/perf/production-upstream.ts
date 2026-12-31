import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { Effect } from "effect";

import { failPerf, PerfError } from "./errors.ts";

const send = (response: ServerResponse, body: unknown) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const makeUpstream = (): Server =>
  createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    if (url.pathname === "/api/v1/nodes" || url.pathname === "/api/v1/pods") {
      if (url.searchParams.has("watch")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.write(
          `${JSON.stringify({
            object: {
              metadata: {
                annotations: { "k8s.io/initial-events-end": "true" },
                resourceVersion: "1",
              },
            },
            type: "BOOKMARK",
          })}\n`
        );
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

/** Synthetic Kubernetes and metrics APIs, closed with the current scope. */
export const upstream = Effect.acquireRelease(
  Effect.callback<
    {
      readonly port: number;
      readonly server: Server;
      readonly sockets: ReadonlySet<Socket>;
    },
    PerfError
  >((resume) => {
    const server = makeUpstream();
    const sockets = new Set<Socket>();
    server.on("connection", (socket: Socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    server.once("error", (error) =>
      resume(Effect.fail(new PerfError({ message: error.message })))
    );
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(
        address === null || typeof address === "string"
          ? failPerf("fixture upstream failed to listen")
          : Effect.succeed({ port: address.port, server, sockets })
      );
    });
  }),
  ({ server }) =>
    Effect.callback<boolean>((resume) => {
      server.closeAllConnections();
      server.close(() => resume(Effect.succeed(true)));
    })
);

export const socketsClosed = (sockets: ReadonlySet<Socket>) =>
  Effect.callback<boolean>((resume) => {
    const check = () => {
      if (sockets.size === 0) {
        resume(Effect.succeed(true));
      }
    };
    for (const socket of sockets) {
      socket.once("close", check);
    }
    check();
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () =>
        failPerf(
          `${sockets.size} synthetic upstream sockets did not close within 5,000 ms`
        ),
    })
  );

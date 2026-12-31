// A fake API server for ExternalSecrets: lists hold one healthy row, and every
// watch is answered the same way.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { makeKubernetesLive } from "@homelab/k8s/live";
import { defaultPolicy } from "@homelab/k8s/reconnect";
import { ConfigProvider, Context, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { ExternalSecretsState } from "./external-secrets.ts";

export const encodeJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Unknown)
);

export const healthy = {
  object: {
    metadata: { name: "healthy", namespace: "synthetic", uid: "healthy" },
    status: { conditions: [{ status: "True", type: "Ready" }] },
  },
  type: "ADDED",
};
export const bookmark = (annotations: Record<string, string>) => ({
  object: { metadata: { annotations, resourceVersion: "2" } },
  type: "BOOKMARK",
});
export const endOfInitial = bookmark({ "k8s.io/initial-events-end": "true" });
export const unversioned = (version: {
  readonly resourceVersion?: string;
}) => ({
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      ...version,
    },
  },
  type: "BOOKMARK",
});
export const expired = { object: { code: 410 }, type: "ERROR" };

export interface Answer {
  readonly ends?: boolean;
  readonly lines: readonly unknown[];
  // What the plain watch from the list sends; it is silent otherwise.
  readonly plain?: readonly unknown[];
  // What every list after the first holds.
  readonly relisted?: readonly unknown[];
  // What every WatchList after the first sends.
  readonly rewatched?: readonly unknown[];
  readonly status?: number;
}

const answerPlain = (response: ServerResponse, lines: readonly unknown[]) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.flushHeaders();
  for (const line of lines) {
    response.write(`${encodeJson(line)}\n`);
  }
};

// Answers every ExternalSecret WatchList the same way and keeps each response so
// a test can write to it later. Lists answer too, as a real server's would.
export const fakeApi = (answer: Answer) =>
  Effect.acquireRelease(
    Effect.callback<{
      plains: ServerResponse[];
      port: number;
      retried: Promise<boolean>;
      server: Server;
      urls: string[];
      watches: ServerResponse[];
    }>((resume) => {
      const plains: ServerResponse[] = [];
      const urls: string[] = [];
      let lists = 0;
      const watches: ServerResponse[] = [];
      const second = Promise.withResolvers<boolean>();
      const server = createServer((request, response) => {
        const url = request.url ?? "";
        const stores = url.includes("clustersecretstores");
        if (stores || !url.includes("watch=true")) {
          const later = !stores && lists > 0 ? answer.relisted : undefined;
          lists += Number(!stores);
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            encodeJson({
              items: stores ? [] : (later ?? [healthy.object]),
              metadata: { resourceVersion: "1" },
            })
          );
          return;
        }
        if (
          !url.includes("sendInitialEvents=true") &&
          answer.status === undefined
        ) {
          plains.push(response);
          answerPlain(response, answer.plain ?? []);
          return;
        }
        urls.push(url);
        watches.push(response);
        if (watches.length === 2) {
          second.resolve(true);
        }
        response.writeHead(answer.status ?? 200, {
          "content-type": "application/json",
        });
        response.flushHeaders();
        const later = watches.length > 1 ? answer.rewatched : undefined;
        for (const line of later ?? answer.lines) {
          response.write(`${encodeJson(line)}\n`);
        }
        if (answer.ends || answer.status !== undefined) {
          response.end();
        }
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(
          Effect.succeed({
            plains,
            port: typeof address === "object" ? (address?.port ?? 0) : 0,
            retried: second.promise,
            server,
            urls,
            watches,
          })
        );
      });
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
  );

export const feedFor = (port: number) =>
  Effect.map(
    Layer.build(
      ExternalSecretsState.layer.pipe(
        Layer.provide(
          makeKubernetesLive({ ...defaultPolicy, baseMs: 10, capMs: 10 })
        ),
        Layer.provide([
          FetchHttpClient.layer,
          NodeFileSystem.layer,
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({
              CONSOLE_K8S_BASE: `http://127.0.0.1:${port}`,
              CONSOLE_K8S_TOKEN: "synthetic",
            })
          ),
        ])
      )
    ),
    (context) =>
      Stream.map(
        Context.get(context, ExternalSecretsState).changes,
        ({ secrets }) => secrets
      )
  );

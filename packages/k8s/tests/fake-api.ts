// The in-process fake API server and the wire fixtures the live-layer
// tests drive: real HTTP, real sockets, scripted list and watch answers.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import type { NodeEvent } from "@homelab/k8s/errors";
import { ConfigProvider, Effect, Layer, Queue } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient } from "effect/http";

import { initialLines } from "./watch-list.ts";
import { KubernetesWireLive } from "./wire-reconnect.ts";

interface ScriptedList {
  readonly status: number;
  readonly body: string;
}

export interface FakeApi {
  readonly port: number;
  readonly close: Effect.Effect<void>;
  // The Authorization header of every connection, in order.
  readonly tokens: string[];
  // Scripted list answers, served in order; the last repeats.
  readonly lists: ScriptedList[];
  // Scripted watch line groups, one per connection; the last repeats.
  readonly watches: (readonly string[])[];
  // Statuses that refuse watch connections; empty accepts them.
  readonly watchRefusals: number[];
  readonly connections: number[];
}

const answerWatch = (
  res: ServerResponse,
  {
    lines,
    list,
    refusals,
  }: {
    lines: readonly string[];
    list: ScriptedList | undefined;
    refusals: readonly number[];
  }
) => {
  const [refusal] = refusals;
  res.writeHead(refusal ?? 200, { "content-type": "application/json" });
  // A group that opens on an error or closes empty never got as far as
  // the initial events.
  const [first] = lines;
  const fails = first === "" || first === GONE_LINE;
  if (refusal === undefined && list !== undefined && !fails) {
    for (const line of initialLines(list.body)) {
      res.write(`${line}\n`);
    }
  }
  for (const line of lines) {
    res.write(`${line}\n`);
  }
  // A quiet watch stays open; [""] is one that closes without an event.
  if (lines.length > 0 || refusals.length > 0) {
    res.end();
    return;
  }
  res.flushHeaders();
};

const isPlainWatch = (url: string) =>
  url.includes("watch=true") && !url.includes("sendInitialEvents=true");

// A plain watch says nothing unless the group is one no watch survives.
const answerPlainWatch = (
  res: ServerResponse,
  group: readonly string[],
  refusals: readonly number[]
) => {
  const [refusal] = refusals;
  const [opening] = group;
  res.writeHead(refusal ?? 200, { "content-type": "application/json" });
  if (refusal !== undefined) {
    res.end();
  } else if (opening === "" || opening === GONE_LINE) {
    res.end(group.map((line) => `${line}\n`).join(""));
  } else {
    res.flushHeaders();
  }
};

export const startFakeApi = (): Effect.Effect<FakeApi, never, Scope.Scope> =>
  Effect.suspend(() => {
    const tokens: string[] = [];
    const lists: ScriptedList[] = [];
    const watches: (readonly string[])[] = [];
    const watchRefusals: number[] = [];
    const connections: number[] = [];
    let connection = 0;
    let listedAt = 0;

    const server: Server = createServer((req, res) => {
      const url = req.url ?? "";
      if (isPlainWatch(url)) {
        answerPlainWatch(
          res,
          watches[Math.min(listedAt + 1, watches.length - 1)] ?? [],
          watchRefusals
        );
        return;
      }
      if (!url.includes("watch=true")) {
        listedAt = connection;
      }
      connections.push(connection);
      tokens.push(req.headers.authorization ?? "");
      const at = connection;
      const watching = url.includes("watch=true");
      // An attempt takes two of the script's slots: its rows, which the list
      // and the watch's initial events both send, then its live lines.
      // A polled kind has no watch, so its lists are its attempts.
      connection += watching ? 2 : Number(url.includes("clustersecretstores"));
      const list = lists[Math.min(at, lists.length - 1)];
      const [refusal] = watchRefusals;

      if (!watching || (refusal === undefined && list?.status !== 200)) {
        if (list === undefined) {
          res.writeHead(500).end("{}");
          return;
        }
        res.writeHead(list.status, { "content-type": "application/json" });
        res.end(list.body);
        return;
      }

      answerWatch(res, {
        lines: watches[Math.min(at + 1, watches.length - 1)] ?? [],
        list,
        refusals: watchRefusals,
      });
    });

    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeApi>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              const port =
                typeof address === "object" && address !== null
                  ? address.port
                  : 0;
              resolve({
                port,
                close: Effect.promise(
                  () =>
                    new Promise<void>((done) => {
                      server.close(() => done());
                      server.closeAllConnections();
                    })
                ),
                tokens,
                lists,
                watches,
                watchRefusals,
                connections,
              });
            });
          })
      ),
      (api) => api.close
    );
  });

const nodeObject = (name: string) => ({
  metadata: { name, creationTimestamp: "2026-11-01T09:00:00Z" },
  spec: {},
  status: { conditions: [{ type: "Ready", status: "True" }] },
});

export const listBody = (
  names: readonly string[],
  resourceVersion: string
): string =>
  JSON.stringify({
    metadata: { resourceVersion },
    items: names.map(nodeObject),
  });

export const watchLine = (type: string, name: string): string =>
  JSON.stringify({ type, object: nodeObject(name) });

export const session = (api: FakeApi, tokenFile: string) =>
  KubernetesWireLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        NodeFileSystem.layer,
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            CONSOLE_K8S_BASE: `http://127.0.0.1:${api.port}`,
            K8S_TOKEN_FILE: tokenFile,
          })
        )
      )
    )
  );

// The reference fold the Console server uses: SYNC replaces the whole
// state, single events upsert or remove. The tests assert on its output,
// so the event contract is pinned, not assumed.
export const foldMachines = (
  events: readonly NameEvent[]
): ReadonlySet<string> => {
  const state = new Set<string>();
  for (const event of events) {
    if (event.type === "SYNC") {
      state.clear();
      for (const name of event.names) {
        state.add(name);
      }
    } else if (event.type === "DELETED") {
      if (event.name !== null) {
        state.delete(event.name);
      }
    } else if (event.name !== null) {
      state.add(event.name);
    }
  }
  return state;
};

export type NameEvent =
  | { readonly type: "SYNC"; readonly names: readonly string[] }
  | {
      readonly type: "ADDED" | "MODIFIED" | "DELETED";
      readonly name: string | null;
    };

export const nameEvent = (event: NodeEvent): NameEvent => {
  if (event.type === "SYNC") {
    return { type: "SYNC", names: event.values.map((machine) => machine.name) };
  }
  return { type: event.type, name: event.value.name };
};

export const TOKEN_FILE = "/tmp/k8s-live-test-token";

export const isolatedTokenFile = () =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "k8s-test-token-"))),
    (dir) => Effect.sync(() => rmSync(dir, { force: true, recursive: true }))
  ).pipe(Effect.map((dir) => path.join(dir, "token")));

// Wire payloads built at module scope: they are data, and building them
// inside Effect code would read as a parse in the error channel.
export const FORBIDDEN_BODY = JSON.stringify({ message: "forbidden" });
export const MALFORMED_LINE = JSON.stringify({
  type: "ADDED",
  object: { nonsense: true },
});
export const GONE_LINE = JSON.stringify({
  type: "ERROR",
  object: { code: 410, message: "gone" },
});

// One SYNC from the watch, failing with the message if it never comes.
export const takeSync = (
  queue: Queue.Queue<NodeEvent>,
  message: string
): Effect.Effect<NodeEvent> =>
  Effect.timeoutOption(Queue.take(queue), "5 seconds").pipe(
    Effect.flatMap((result) =>
      result._tag === "None"
        ? Effect.die(new Error(message))
        : Effect.succeed(result.value)
    )
  );

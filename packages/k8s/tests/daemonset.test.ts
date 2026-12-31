// The DaemonSet kind against a real in-process API server: the decoder's
// boundary, the registration the generic watch reads, and the wire events
// (add, modify, delete, and a fresh SYNC after an expired resourceVersion)
// with a malformed object skipped and logged instead of ending the watch.
import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { DaemonSet } from "@homelab/domain/daemonset";
import type { Endpoint } from "@homelab/k8s/endpoint";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { kindFor, registeredKinds } from "@homelab/k8s/registry";
import { Effect, FileSystem, Layer, Logger, Stream } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { daemonSetSpec, decodeDaemonSet } from "../src/kinds/daemonset.ts";
import { initialLines } from "./watch-list.ts";
import { watchWireKind } from "./wire-reconnect.ts";

// One list body and the watch lines that follow it, indexed by the attempt
// that requested them: the server answers the way a real one does, closing
// the watch after its scripted lines so a reconnect is observable.
interface FakeApi {
  readonly close: Effect.Effect<void>;
  readonly lists: string[];
  readonly port: number;
  readonly watches: (readonly string[])[];
}

const startFakeApi = (): Effect.Effect<FakeApi, never, Scope.Scope> =>
  Effect.suspend(() => {
    const lists: string[] = [];
    const watches: (readonly string[])[] = [];
    let attempt = -1;
    const server: Server = createServer((request, response) => {
      if (!(request.url ?? "").includes("sendInitialEvents=true")) {
        response.writeHead(400).end("{}");
        return;
      }
      attempt += 1;
      const list = lists[Math.min(attempt, lists.length - 1)] ?? "{}";
      // The initial events, then one NDJSON line per live event.
      const lines = [
        ...initialLines(list),
        ...(watches[Math.min(attempt, watches.length - 1)] ?? []),
      ];
      response.writeHead(200, { "content-type": "application/json" });
      response.end(lines.map((line) => `${line}\n`).join(""));
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeApi>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              resolve({
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                lists,
                port:
                  typeof address === "object" && address !== null
                    ? address.port
                    : 0,
                watches,
              });
            });
          })
      ),
      (api) => api.close
    );
  });

// A DaemonSet as the API sends it: extra fields the domain does not model
// ride along, which is exactly what the boundary decode must ignore.
const daemonSetJson = (name: string, numberReady: number) => ({
  apiVersion: "apps/v1",
  kind: "DaemonSet",
  metadata: {
    annotations: { "deprecated.daemonset.template.generation": "2" },
    creationTimestamp: "2026-10-07T18:18:41Z",
    generation: 2,
    labels: { "k8s-app": name },
    name,
    namespace: "kube-system",
    resourceVersion: "9",
    uid: `uid-${name}`,
  },
  spec: {
    minReadySeconds: 0,
    revisionHistoryLimit: 10,
    selector: { matchLabels: { "k8s-app": name } },
    template: {
      metadata: { labels: { "k8s-app": name } },
      spec: {
        containers: [{ image: `registry.k8s.io/${name}:v1.32.1`, name }],
        restartPolicy: "Always",
      },
    },
    updateStrategy: {
      rollingUpdate: { maxSurge: 0, maxUnavailable: 1 },
      type: "RollingUpdate",
    },
  },
  status: {
    currentNumberScheduled: 5,
    desiredNumberScheduled: 5,
    numberAvailable: numberReady,
    numberMisscheduled: 0,
    numberReady,
    numberUnavailable: 5 - numberReady,
    observedGeneration: 2,
    updatedNumberScheduled: 5,
  },
});

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (
  type: "ADDED" | "MODIFIED" | "DELETED",
  object: unknown
): string => JSON.stringify({ type, object });

// An object that is not a DaemonSet: the watch must skip it and keep going.
const MALFORMED = watchLine("ADDED", { metadata: {}, spec: {} });

// The expired-resourceVersion envelope: the next attempt re-lists and SYNCs.
const DELIVERED = watchLine("MODIFIED", daemonSetJson("kube-proxy", 5));
const GONE = JSON.stringify({
  type: "ERROR",
  object: { code: 410, message: "gone" },
});

const endpointFor = (api: FakeApi): Endpoint => ({
  base: `http://127.0.0.1:${api.port}`,
  mode: "override",
  staticToken: "",
  tokenFile: null,
});

const watchOf = (
  api: FakeApi,
  client: HttpClient.HttpClient,
  fs: FileSystem.FileSystem
) =>
  watchWireKind(client, endpointFor(api), daemonSetSpec).pipe(
    Stream.provideService(FileSystem.FileSystem, fs)
  );

const collectedLogs = (logs: string[]) =>
  Logger.make((options) => {
    logs.push(String(options.message));
  });

const syncNames = (
  event: ResourceEvent<DaemonSet> | undefined
): readonly string[] =>
  event?.type === "SYNC"
    ? event.values.map((value) => value.metadata.name)
    : [];

it.effect(
  "the decoder keeps fields, their absence, and impossible counts",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeDaemonSet(daemonSetJson("kube-proxy", 5));
      assert.equal(decoded.metadata.name, "kube-proxy");
      assert.equal(decoded.metadata.generation, 2);
      assert.equal(decoded.spec.updateStrategy.type, "RollingUpdate");
      assert.equal(decoded.spec.updateStrategy.rollingUpdate?.maxSurge, 0);
      assert.deepEqual(decoded.spec.template.spec.containers, [
        { image: "registry.k8s.io/kube-proxy:v1.32.1", name: "kube-proxy" },
      ]);
      assert.equal(decoded.status?.numberReady, 5);
      assert.equal(decoded.status?.numberUnavailable, 0);

      // A DaemonSet the controller has not observed has no status at all.
      const unobserved = yield* decodeDaemonSet({
        metadata: {
          creationTimestamp: "2026-10-07T18:18:41Z",
          generation: 1,
          name: "kube-proxy",
          namespace: "kube-system",
        },
        spec: {
          selector: { matchLabels: { "k8s-app": "kube-proxy" } },
          template: {
            spec: { containers: [{ image: "x", name: "kube-proxy" }] },
          },
          updateStrategy: { type: "RollingUpdate" },
        },
      });
      assert.isUndefined(unobserved.status);

      const failure = yield* Effect.flip(
        decodeDaemonSet({
          ...daemonSetJson("kube-proxy", 5),
          status: {
            currentNumberScheduled: 5,
            desiredNumberScheduled: 5,
            numberMisscheduled: 0,
            numberReady: -1,
          },
        })
      );
      assert.equal(failure._tag, "KubernetesError");
      assert.equal(failure.kind, "decode");

      assert.include(registeredKinds(), "daemonsets");
      assert.equal(kindFor("daemonsets")?.path, "/apis/apps/v1/daemonsets");
    })
);

it.live(
  "add, modify, and delete arrive, and a malformed object is skipped",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeApi();
      api.lists.push(listBody([], "1"));
      api.watches.push([
        watchLine("ADDED", daemonSetJson("kube-proxy", 5)),
        MALFORMED,
        watchLine("MODIFIED", daemonSetJson("kube-proxy", 4)),
        watchLine("DELETED", daemonSetJson("kube-proxy", 4)),
      ]);

      const client = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const logs: string[] = [];
      const events = yield* Effect.withLogger(
        Stream.runCollect(
          watchOf(api, client, fs).pipe(
            Stream.filter((event) => event.type !== "SYNC"),
            Stream.take(3)
          )
        ),
        collectedLogs(logs)
      );

      assert.deepEqual(
        [...events].map((event) => event.type),
        ["ADDED", "MODIFIED", "DELETED"]
      );
      assert.isTrue(
        logs.some((message) =>
          message.includes("skipping an undecodable object")
        )
      );
      yield* api.close;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer)
      )
    )
);

it.live("an expired resourceVersion re-lists and emits a fresh SYNC", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    // First snapshot: one DaemonSet and one object the API could never send.
    api.lists.push(
      listBody([daemonSetJson("kube-proxy", 5), { metadata: {} }], "1")
    );
    api.watches.push([DELIVERED, GONE]);
    // The reconnect re-lists: a second DaemonSet has now been created.
    api.lists.push(
      listBody(
        [daemonSetJson("kube-proxy", 5), daemonSetJson("node-exporter", 4)],
        "2"
      )
    );
    api.watches.push([DELIVERED]);

    const client = yield* HttpClient.HttpClient;
    const fs = yield* FileSystem.FileSystem;
    const logs: string[] = [];
    const events = yield* Effect.withLogger(
      Stream.runCollect(
        watchOf(api, client, fs).pipe(
          Stream.filter((event) => event.type === "SYNC"),
          Stream.take(2)
        )
      ),
      collectedLogs(logs)
    );

    const snapshots = [...events];
    assert.equal(snapshots.length, 2);
    assert.deepEqual(syncNames(snapshots[0]), ["kube-proxy"]);
    assert.deepEqual(syncNames(snapshots[1]), ["kube-proxy", "node-exporter"]);
    assert.isTrue(
      logs.some((message) => message.includes("skipping an undecodable object"))
    );
    yield* api.close;
  }).pipe(
    Effect.provide(Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer))
  )
);

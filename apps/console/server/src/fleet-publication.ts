import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { FleetInventory } from "@homelab/domain/fleet";
import { connect, resolveEndpoint } from "@homelab/k8s/endpoint";
import { Clock, Config, Data, Effect, Option, Schema } from "effect";

import { FleetObservations } from "./fleet-observations.ts";
import {
  projectFleetSnapshot,
  serializeFleetSnapshot,
} from "./fleet-publisher.ts";

const resources = {
  claims: "/api/v1/persistentvolumeclaims",
  deployments: "/apis/apps/v1/deployments",
  endpointSlices: "/apis/discovery.k8s.io/v1/endpointslices",
  ingresses: "/apis/networking.k8s.io/v1/ingresses",
  leases: "/apis/coordination.k8s.io/v1/namespaces/kube-node-lease/leases",
  nodes: "/api/v1/nodes",
  pods: "/api/v1/pods",
  replicaSets: "/apis/apps/v1/replicasets",
  services: "/api/v1/services",
  statefulSets: "/apis/apps/v1/statefulsets",
  volumes: "/api/v1/persistentvolumes",
} satisfies Record<keyof FleetObservations, string>;
const target = "/api/v1/namespaces/agents/configmaps/console-fleet-snapshot";
const dataKey = "fleet-snapshot.json";
const decodePage = Schema.decodeUnknownEffect(
  Schema.Struct({
    items: Schema.Array(Schema.Unknown),
    metadata: Schema.Struct({ continue: Schema.optionalKey(Schema.String) }),
  })
);
const decodeInventory = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetInventory)
);

class FleetPublicationError extends Data.TaggedError("FleetPublicationError")<{
  readonly message: string;
}> {}
const failure = (message: string) => new FleetPublicationError({ message });
const requestSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(10_000)]);

type Send = (path: string, init: RequestInit) => Promise<Response>;

// @effect-diagnostics-next-line asyncFunction:off -- native Fetch response adapter
const fetchPage = async (send: Send, path: string, signal: AbortSignal) => {
  const response = await send(path, { signal: requestSignal(signal) });
  if (!response.ok) {
    await response.body?.cancel();
    // slop: this native Fetch adapter rejects into Effect.tryPromise.
    throw failure("Kubernetes list request failed.");
  }
  return response.json();
};

const list = Effect.fnUntraced(function* (send: Send, path: string) {
  const items: unknown[] = [];
  let cursor = "";
  do {
    const query = new URLSearchParams({ limit: "250" });
    if (cursor !== "") {
      query.set("continue", cursor);
    }
    const page = yield* Effect.tryPromise({
      catch: () => failure(`Could not list fleet observations at ${path}.`),
      try: (signal) => fetchPage(send, `${path}?${query}`, signal),
    }).pipe(
      Effect.flatMap((raw) =>
        decodePage(raw).pipe(
          Effect.mapError(() =>
            failure(`Invalid fleet list response at ${path}.`)
          )
        )
      )
    );
    items.push(...page.items);
    cursor = page.metadata.continue ?? "";
  } while (cursor !== "");
  return items;
});

const observe = (send: Send) =>
  Effect.all(
    Object.fromEntries(
      Object.entries(resources).map(([name, path]) => [name, list(send, path)])
    ),
    { concurrency: 4 }
  ).pipe(
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(FleetObservations)(raw).pipe(
        Effect.mapError(() =>
          failure("Kubernetes returned malformed fleet observations.")
        )
      )
    )
  );

const readInventoryFile = (filename: Option.Option<string>) =>
  Option.isNone(filename)
    ? Effect.succeed(null)
    : Effect.tryPromise({
        catch: (error) =>
          error instanceof Error && "code" in error && error.code === "ENOENT"
            ? "missing"
            : failure("Fleet inventory could not be read."),
        try: () => readFile(filename.value, "utf-8"),
      }).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            error === "missing" ? Effect.succeed(null) : Effect.fail(error),
          onSuccess: Effect.succeed,
        })
      );

const optionalInventory = (filename: Option.Option<string>) =>
  readInventoryFile(filename).pipe(
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeed(null)
        : decodeInventory(raw).pipe(
            Effect.mapError(() =>
              failure("Fleet inventory did not match its schema.")
            )
          )
    )
  );

// @effect-diagnostics-next-line asyncFunction:off -- native same-directory atomic rename adapter
const replaceFile = async (filename: string, json: string) => {
  const directory = await mkdtemp(
    nodePath.join(nodePath.dirname(filename), ".fleet-snapshot-")
  );
  // slop: the filesystem adapter must remove the temporary directory even when the rename fails.
  try {
    const draft = nodePath.join(directory, dataKey);
    await writeFile(draft, json, { mode: 0o644 });
    await rename(draft, filename);
  } finally {
    await rm(directory, { recursive: true });
  }
};

export const writePublishedFleetSnapshot = (filename: string, json: string) =>
  Effect.tryPromise({
    catch: () => failure("Fleet snapshot could not be written."),
    try: () => replaceFile(filename, json),
  });

// @effect-diagnostics-next-line asyncFunction:off -- native Fetch response adapter
const patchSnapshot = async (send: Send, json: string, signal: AbortSignal) => {
  const response = await send(target, {
    body: JSON.stringify({ data: { [dataKey]: json } }),
    headers: { "content-type": "application/merge-patch+json" },
    method: "PATCH",
    signal: requestSignal(signal),
  });
  await response.body?.cancel();
  return response.status;
};

const publishConfigMap = (send: Send, json: string) =>
  Effect.tryPromise({
    catch: () => failure("Fleet snapshot ConfigMap update failed."),
    try: (signal) => patchSnapshot(send, json, signal),
  }).pipe(
    Effect.flatMap((status) =>
      status === 200
        ? Effect.void
        : Effect.fail(
            failure(`Fleet snapshot ConfigMap update returned HTTP ${status}.`)
          )
    )
  );

export const publishFleetSnapshot = Effect.fnUntraced(function* (send: Send) {
  const inventoryPath = yield* Config.String(
    "CONSOLE_FLEET_INVENTORY_PATH"
  ).pipe(Config.option);
  const outputPath = yield* Config.String("CONSOLE_FLEET_OUTPUT_PATH").pipe(
    Config.option
  );
  const [observations, inventory] = yield* Effect.all(
    [observe(send), optionalInventory(inventoryPath)],
    { concurrency: 2 }
  );
  const observedAt = yield* Clock.currentTimeMillis;
  const json = yield* Effect.try({
    catch: () =>
      failure("Projection did not produce a publishable fleet snapshot."),
    try: () =>
      serializeFleetSnapshot(
        projectFleetSnapshot(observations, inventory ?? undefined, observedAt),
        observedAt
      ),
  });
  yield* Option.isSome(outputPath)
    ? writePublishedFleetSnapshot(outputPath.value, json)
    : publishConfigMap(send, json);
});

export const publishFromKubernetes = Effect.gen(function* () {
  const endpoint = yield* resolveEndpoint.pipe(
    Effect.mapError(() =>
      failure("Fleet publisher could not resolve the Kubernetes API.")
    )
  );
  const { base, token } = yield* connect(endpoint).pipe(
    Effect.mapError(() =>
      failure("Fleet publisher could not authenticate to the Kubernetes API.")
    )
  );
  yield* publishFleetSnapshot((path, init) =>
    // slop: this Kubernetes Fetch adapter implements the publisher's injectable request boundary.
    fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        accept: "application/json",
        ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
      },
      redirect: "error",
    })
  );
});

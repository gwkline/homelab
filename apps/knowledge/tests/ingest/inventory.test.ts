import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { createMemoryManifestStore } from "../../server/ingest/git-sync.ts";
import { createMemoryIngestStore } from "../../server/ingest/memory-store.ts";
import {
  createMemoryPipelineSink,
  createPipelineHandler,
} from "../../server/ingest/pipeline-worker.ts";
import { runWorkerCycle } from "../../server/ingest/worker.ts";
import {
  bearer,
  createHarness,
  getJson,
  makeIngestBody,
  makeWorkerConfig,
  noopLogger,
} from "./helpers.ts";

it("a file-source inventory tombstones paths the publisher no longer lists", async () => {
  const store = createMemoryIngestStore();
  const { app } = createHarness({ store });
  const sink = createMemoryPipelineSink();
  const registered = await app.request("/v1/ingest", {
    body: JSON.stringify(
      makeIngestBody({
        namespace: "personal",
        source: {
          kind: "file",
          sourceId: "personal",
        },
      })
    ),
    headers: bearer(),
    method: "POST",
  });
  assert.equal(registered.status, 202);
  const publish = (externalId: string, content: string) =>
    app.request("/v1/ingest/version", {
      body: JSON.stringify({
        content,
        externalId,
        namespace: "personal",
        sourceId: "personal",
      }),
      headers: bearer(),
      method: "POST",
    });
  assert.equal((await publish("keep.md", "keep this note")).status, 202);
  assert.equal((await publish("drop.md", "drop this note")).status, 202);
  await runWorkerCycle({
    config: makeWorkerConfig(),
    handler: createPipelineHandler({
      manifests: createMemoryManifestStore(),
      sink,
      store,
    }),
    logger: noopLogger,
    store,
  });
  const before = await store.listSources("personal");
  assert.equal(before[0]?.documentCount, 2);

  const refused = await app.request("/v1/ingest/inventory", {
    body: JSON.stringify({
      externalIds: ["keep.md"],
      namespace: "homelab-docs",
      sourceId: "homelab-docs",
    }),
    headers: bearer(),
    method: "POST",
  });
  assert.equal(refused.status, 404);

  const applied = await app.request("/v1/ingest/inventory", {
    body: JSON.stringify({
      externalIds: ["keep.md"],
      namespace: "personal",
      sourceId: "personal",
    }),
    headers: bearer(),
    method: "POST",
  });
  assert.equal(applied.status, 200);
  assert.deepEqual(await getJson(applied), { kept: 1, tombstoned: 1 });
  const after = await store.listSources("personal");
  assert.equal(after[0]?.documentCount, 1);
});

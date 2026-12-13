// Every mutating action over a real socket: the live action layer against
// the in-process API server that keeps a job and cronjob store. The answers
// decode through the same schemas a cluster's would, so the wire contract,
// the dry-run promise and the distinct failure kinds are pinned end to end.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { KubernetesActions } from "../../src/actions/actions.ts";
import {
  CRONJOB_NAME,
  cronJobJson,
  JOB_NAME,
  manifest,
  startFakeK8s,
  STATUS_BODY,
} from "../../src/actions/fake/k8s-server.ts";
import { KubernetesActionsLive } from "../../src/actions/live.ts";

const session = (port: number) =>
  KubernetesActionsLive.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeFileSystem.layer),
    Layer.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord({
          CONSOLE_K8S_BASE: `http://127.0.0.1:${port}`,
        })
      )
    )
  );

const actionsAt = (port: number) =>
  Effect.provide(KubernetesActions, session(port));

it.live("create, delete, suspend and resume round-trip over the socket", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    const actions = yield* actionsAt(api.port);

    const created = yield* actions.createJob({
      dryRun: false,
      manifest,
      namespace: "sandbox",
    });
    assert.equal(created.name, JOB_NAME);
    assert.deepEqual(created.images, ["busybox:1.36"]);

    api.cronjobs.set(CRONJOB_NAME, cronJobJson(false));
    const suspended = yield* actions.suspendCronJob({
      dryRun: false,
      name: CRONJOB_NAME,
      namespace: "sandbox",
    });
    assert.isTrue(suspended.spec.suspend);
    const resumed = yield* actions.resumeCronJob({
      dryRun: false,
      name: CRONJOB_NAME,
      namespace: "sandbox",
    });
    assert.isFalse(resumed.spec.suspend);

    const deleted = yield* actions.deleteJob({
      dryRun: false,
      name: JOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(deleted.status, "Success");
    assert.isFalse(api.jobs.has(JOB_NAME));

    const methods = api.requests.map((request) => request.method);
    assert.deepEqual(methods, ["POST", "PATCH", "PATCH", "DELETE"]);
  })
);

it.live("a dry-run answers and writes nothing", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    api.cronjobs.set(CRONJOB_NAME, cronJobJson(false));
    const actions = yield* actionsAt(api.port);

    const created = yield* actions.createJob({
      dryRun: true,
      manifest,
      namespace: "sandbox",
    });
    assert.equal(created.name, JOB_NAME);
    assert.equal(api.jobs.size, 0);

    yield* actions.createJob({ dryRun: false, manifest, namespace: "sandbox" });
    const deleted = yield* actions.deleteJob({
      dryRun: true,
      name: JOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(deleted.status, "Success");
    assert.isTrue(api.jobs.has(JOB_NAME));

    const suspended = yield* actions.suspendCronJob({
      dryRun: true,
      name: CRONJOB_NAME,
      namespace: "sandbox",
    });
    assert.isTrue(suspended.spec.suspend);
    assert.equal(api.cronjobs.get(CRONJOB_NAME)?.spec.suspend, false);

    // The one non-dry create is the second request; every other request
    // was a dry-run and must carry the flag.
    for (const [index, request] of api.requests.entries()) {
      if (index !== 1) {
        assert.include(request.url, "dryRun=All");
      }
    }
  })
);

it.live(
  "a refused dry-run, a forbidden identity and a missing object stay distinct",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeK8s();
      const actions = yield* actionsAt(api.port);

      api.failNext.push({ body: STATUS_BODY, method: "POST", status: 400 });
      const refused = yield* Effect.flip(
        actions.createJob({ dryRun: true, manifest, namespace: "sandbox" })
      );
      assert.equal(refused.kind, "refused");
      assert.equal(refused.status, 400);

      api.failNext.push({ body: STATUS_BODY, method: "POST", status: 403 });
      const forbidden = yield* Effect.flip(
        actions.createJob({ dryRun: true, manifest, namespace: "sandbox" })
      );
      assert.equal(forbidden.kind, "forbidden");
      assert.equal(forbidden.status, 403);

      const missing = yield* Effect.flip(
        actions.suspendCronJob({
          dryRun: false,
          name: CRONJOB_NAME,
          namespace: "sandbox",
        })
      );
      assert.equal(missing.kind, "not-found");
    })
);

it.live("an invalid input is refused before any request leaves", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    const actions = yield* actionsAt(api.port);

    const name = yield* Effect.flip(
      actions.deleteJob({
        dryRun: true,
        name: "Not_Valid",
        namespace: "sandbox",
      })
    );
    assert.equal(name.kind, "config");
    assert.equal(api.requests.length, 0);
  })
);

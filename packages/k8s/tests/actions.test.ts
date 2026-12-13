import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { KubernetesActions } from "../src/actions/actions.ts";
import { KubernetesActionsFake } from "../src/actions/fake.ts";
import type { ActionsCall } from "../src/actions/fake.ts";
import {
  cronJobJson,
  CRONJOB_NAME,
  JOB_NAME,
  jobJson,
  manifest,
  MANIFEST_BODY,
  startFakeK8s,
  STATUS_BODY,
  SUSPEND_BODY,
} from "../src/actions/fake/k8s-server.ts";
import type { FakeK8s } from "../src/actions/fake/k8s-server.ts";
import { KubernetesActionsLive } from "../src/actions/live.ts";

// The action boundary against a real in-process API server that keeps a
// job and cronjob store. Responses are decoded through the same schemas a
// live cluster's answer would be, so these tests pin the wire contract and
// the dry-run promise, not a shortcut.

const session = (api: FakeK8s) =>
  KubernetesActionsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        NodeFileSystem.layer,
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            CONSOLE_K8S_BASE: `http://127.0.0.1:${api.port}`,
          })
        )
      )
    )
  );

const live = (api: FakeK8s) => Effect.provide(KubernetesActions, session(api));

it.live("creating a job posts the manifest and decodes the new job", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    const actions = yield* live(api);
    const job = yield* actions.createJob({
      dryRun: false,
      manifest,
      namespace: "sandbox",
    });
    assert.equal(job.name, JOB_NAME);
    assert.deepEqual(job.images, ["busybox:1.36"]);
    const [request] = api.requests;
    assert.equal(request?.method, "POST");
    assert.equal(
      new URL(request?.url ?? "", "http://fake").pathname,
      "/apis/batch/v1/namespaces/sandbox/jobs"
    );
    assert.equal(request?.body, MANIFEST_BODY);
    assert.equal(api.jobs.size, 1);
    yield* api.close;
  })
);

it.live("deleting a job asks for a cascade and decodes the status answer", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    const actions = yield* live(api);
    yield* actions.createJob({ dryRun: false, manifest, namespace: "sandbox" });
    const answer = yield* actions.deleteJob({
      dryRun: false,
      name: JOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(answer.status, "Success");
    const url = new URL(api.requests.at(-1)?.url ?? "", "http://fake");
    assert.equal(url.searchParams.get("propagationPolicy"), "Background");
    assert.isFalse(api.jobs.has(JOB_NAME));
    yield* api.close;
  })
);

it.live("suspending and resuming a cronjob sends a merge patch", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    api.cronjobs.set(CRONJOB_NAME, cronJobJson(false));
    const actions = yield* live(api);
    const suspended = yield* actions.suspendCronJob({
      dryRun: false,
      name: CRONJOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(suspended.spec.suspend, true);
    const request = api.requests.at(-1);
    assert.equal(request?.contentType, "application/merge-patch+json");
    assert.equal(request?.body, SUSPEND_BODY);
    yield* actions.resumeCronJob({
      dryRun: false,
      name: CRONJOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(api.cronjobs.get(CRONJOB_NAME)?.spec.suspend, false);
    yield* api.close;
  })
);

it.live("a dry-run answers and changes nothing", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    api.cronjobs.set(CRONJOB_NAME, cronJobJson(false));
    const actions = yield* live(api);
    const created = yield* actions.createJob({
      dryRun: true,
      manifest,
      namespace: "sandbox",
    });
    assert.equal(created.name, JOB_NAME);
    assert.equal(api.jobs.size, 0);
    const suspended = yield* actions.suspendCronJob({
      dryRun: true,
      name: CRONJOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(suspended.spec.suspend, true);
    assert.equal(api.cronjobs.get(CRONJOB_NAME)?.spec.suspend, false);
    yield* actions.createJob({ dryRun: false, manifest, namespace: "sandbox" });
    const deleted = yield* actions.deleteJob({
      dryRun: true,
      name: JOB_NAME,
      namespace: "sandbox",
    });
    assert.equal(deleted.status, "Success");
    assert.isTrue(api.jobs.has(JOB_NAME));
    for (const index of [0, 1, 3]) {
      assert.include(api.requests[index]?.url ?? "", "dryRun=All");
    }
    yield* api.close;
  })
);

it.live("a refused dry-run and a forbidden identity keep distinct kinds", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    const actions = yield* live(api);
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
    assert.equal(api.jobs.size, 0);
    yield* api.close;
  })
);

it.live("an invalid input is refused before any request leaves", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    const actions = yield* live(api);
    const name = yield* Effect.flip(
      actions.deleteJob({
        dryRun: true,
        name: "Not_Valid",
        namespace: "sandbox",
      })
    );
    assert.equal(name.kind, "config");
    const outside = yield* Effect.flip(
      actions.createJob({
        dryRun: true,
        manifest: {
          ...manifest,
          metadata: { ...manifest.metadata, namespace: "other" },
        },
        namespace: "sandbox",
      })
    );
    assert.equal(outside.kind, "config");
    assert.equal(api.requests.length, 0);
    yield* api.close;
  })
);

it.effect("the fake layer scripts the answers a page will receive", () =>
  Effect.gen(function* () {
    const calls: ActionsCall[] = [];
    const layer = KubernetesActionsFake(
      () => Effect.succeed({ body: jobJson, status: 201 }),
      calls
    );
    const job = yield* Effect.provide(KubernetesActions, layer).pipe(
      Effect.flatMap((actions) =>
        actions.createJob({ dryRun: true, manifest, namespace: "sandbox" })
      )
    );
    assert.equal(job.name, JOB_NAME);
    assert.equal(calls[0]?.action, "createJob");
    assert.equal(calls[0]?.input.dryRun, true);
  })
);

it.effect("the fake layer shares the live status kinds", () =>
  Effect.gen(function* () {
    const layer = KubernetesActionsFake(() =>
      Effect.succeed({ body: STATUS_BODY, status: 403 })
    );
    const error = yield* Effect.provide(KubernetesActions, layer).pipe(
      Effect.flatMap((actions) =>
        actions.suspendCronJob({
          dryRun: false,
          name: CRONJOB_NAME,
          namespace: "sandbox",
        })
      ),
      Effect.flip
    );
    assert.equal(error.kind, "forbidden");
  })
);

import { it } from "@effect/vitest";
import { isConfirmed, isEligible } from "@homelab/api/action-policy";
import { RollbackRequest } from "@homelab/api/actions";
import type { ConsoleAction } from "@homelab/api/actions";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { assert, describe } from "vitest";

import { mutate } from "../server/src/action-kube.ts";
import { getDeployerStatus } from "../server/src/deployer-action-kube.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeRequest = Schema.encodeSync(Schema.fromJsonString(RollbackRequest));
const decodePatch = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Record(Schema.String, Schema.String),
      metadata: Schema.Struct({ resourceVersion: Schema.String }),
    })
  )
);
const target = { name: "my-app", namespace: "agents", uid: "1234-abcd" };
const scheduleTarget = {
  name: "deployer",
  namespace: "agents",
  uid: "cron-uid",
};
const prior = { at: "2026-12-21T00:00:00Z", revision: "b".repeat(40) };
const latest = "a".repeat(40);
const rollback: ConsoleAction = {
  _tag: "RollbackApp",
  confirmation: target.name,
  kind: "Deployment",
  previous: prior,
  target,
};
const healthy = (image: string) => ({
  spec: { containers: [{ image, name: "app" }] },
});
const managedApp = {
  metadata: {
    annotations: {
      "deployer.homelab/history": encodeJson({
        good: { ...prior, template: healthy("app:old") },
        previous: null,
      }),
      "deployer.homelab/revision": latest,
      "deployer.homelab/synced-at": prior.at,
    },
    resourceVersion: "9",
    uid: target.uid,
  },
  spec: { template: healthy("app:new") },
};

describe("Deployer actions", () => {
  it("only controls the designated deployer and requires an app name for rollback", () => {
    const pause = {
      _tag: "PauseDeployer",
      confirmation: true,
      target: scheduleTarget,
    } as const;
    assert.isTrue(isEligible(pause));
    assert.isFalse(isEligible({ ...pause, target }));
    assert.isFalse(
      isEligible({ ...rollback, target: { ...target, name: "console" } })
    );
    assert.isFalse(isConfirmed({ ...rollback, confirmation: true }));
    assert.isTrue(isConfirmed(rollback));
  });

  it.effect(
    "writes only a revision request to the queue; projects pending and finished outcomes",
    () =>
      Effect.gen(function* () {
        const writes: { path: string; body: unknown }[] = [];
        let data: Record<string, string> = {};
        const id = "00000000-0000-4000-8000-000000000000";
        const send: Parameters<typeof mutate>[0] = (request) =>
          Effect.gen(function* () {
            if (request.method === "PATCH") {
              assert.strictEqual(request.body._tag, "Uint8Array");
              if (request.body._tag === "Uint8Array") {
                const body = yield* decodePatch(
                  new TextDecoder().decode(request.body.body)
                ).pipe(Effect.orDie);
                writes.push({ path: request.url, body });
                ({ data } = body);
              }
            }
            let value: unknown = managedApp;
            if (request.url.endsWith("/cronjobs/deployer")) {
              value = {
                metadata: { resourceVersion: "10", uid: scheduleTarget.uid },
                spec: { suspend: true },
              };
            } else if (request.url.endsWith("/configmaps/deployer-rollback")) {
              value = {
                data,
                metadata: { resourceVersion: "11", uid: "queue" },
              };
            }
            return HttpClientResponse.fromWeb(request, Response.json(value));
          });
        yield* mutate(send, rollback, prior.at, id);
        assert.deepEqual(writes, [
          {
            body: {
              data: {
                request: encodeRequest({
                  id,
                  app: { ...target, kind: "Deployment" },
                  previous: prior,
                }),
              },
              metadata: { resourceVersion: "11" },
            },
            path: "/api/v1/namespaces/agents/configmaps/deployer-rollback",
          },
        ]);
        const app = { ...target, kind: "Deployment" } as const;
        const pending = yield* getDeployerStatus(send, app);
        assert.strictEqual(pending.rollback?.state, "pending");
        assert.strictEqual(pending.app?.revision, latest);
        assert.strictEqual(pending.app?.syncedAt, prior.at);
        const resume = yield* Effect.result(
          mutate(
            send,
            {
              _tag: "ResumeDeployer",
              confirmation: true,
              target: scheduleTarget,
            },
            prior.at
          )
        );
        assert.strictEqual(
          resume._tag === "Failure" && resume.failure.code,
          "conflict"
        );
        assert.lengthOf(writes, 1);
        for (const state of ["applied", "failed"] as const) {
          data.outcome = encodeJson({
            id,
            message: "Worker reported outcome.",
            state,
          });
          const reported = yield* getDeployerStatus(send, app);
          assert.strictEqual(reported.queuePending, false);
          assert.deepEqual(reported.rollback, {
            message: "Worker reported outcome.",
            revision: prior.revision,
            state,
          });
        }
      })
  );
});

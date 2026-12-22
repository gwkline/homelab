import { it } from "@effect/vitest";
import { isConfirmed, isEligible } from "@homelab/api/action-policy";
import type { ConsoleAction } from "@homelab/api/actions";
import type { CronJobInventory } from "@homelab/api/jobs";
import { decodeCronJob } from "@homelab/k8s/kinds/cronjob";
import { Effect } from "effect";
import { HttpClientResponse } from "effect/http";
import { assert, describe } from "vitest";

import { mutate } from "../server/src/action-kube.ts";
import { actionSerialization } from "../server/src/action-server.ts";
import { cronJobInventoryOf } from "../server/src/feeds/jobs/jobs-state.ts";
import { batchActions, workloadActions } from "../web/src/action-choices.ts";

const target = { name: "my-app", namespace: "agents", uid: "1234-abcd" };
const scale: ConsoleAction = {
  _tag: "Scale",
  confirmation: "my-app",
  kind: "StatefulSet",
  replicas: 0,
  target,
};

describe("Console actions", () => {
  it("offers scale but not restart for paused and OnDelete controllers", () => {
    const workload = { ...target, desiredReplicas: 1 };
    assert.deepEqual(
      workloadActions("Deployment", { ...workload, paused: true }).map(
        (item) => item._tag
      ),
      ["Scale"]
    );
    assert.deepEqual(
      workloadActions("StatefulSet", {
        ...workload,
        updateStrategy: "OnDelete",
      }).map((item) => item._tag),
      ["Scale"]
    );
    assert.deepEqual(
      workloadActions("Deployment", workload).map((item) => item._tag),
      ["Restart", "Scale"]
    );
  });

  it.effect("offers Run now only for admissible CronJob templates", () =>
    Effect.gen(function* () {
      const metadata = {
        ...target,
        namespace: "sandbox",
        creationTimestamp: "2026-12-22T00:00:00.000Z",
      };
      const project = (
        spec: object
      ): Effect.Effect<
        CronJobInventory,
        Effect.Error<ReturnType<typeof decodeCronJob>>
      > =>
        decodeCronJob({
          metadata,
          spec: {
            schedule: "* * * * *",
            jobTemplate: { spec: { template: { spec } } },
          },
        }).pipe(Effect.map(cronJobInventoryOf));
      const plain = { containers: [{ name: "job" }], restartPolicy: "Never" };
      const eligible = yield* project(plain);
      const secretEnv = yield* project({
        ...plain,
        containers: [
          {
            name: "job",
            env: [
              {
                name: "TOKEN",
                valueFrom: { secretKeyRef: { name: "private", key: "token" } },
              },
            ],
          },
        ],
      });
      const secretInit = yield* project({
        ...plain,
        initContainers: [
          { name: "init", envFrom: [{ secretRef: { name: "private" } }] },
        ],
      });
      assert.deepEqual(
        batchActions(undefined, eligible).map((item) => item._tag),
        ["RunSchedule", "SuspendSchedule"]
      );
      assert.deepEqual(
        batchActions(undefined, secretEnv).map((item) => item._tag),
        ["SuspendSchedule"]
      );
      assert.deepEqual(
        batchActions(undefined, secretInit).map((item) => item._tag),
        ["SuspendSchedule"]
      );
    })
  );

  it("requires an exact name for destructive changes and an explicit confirmation for others", () => {
    assert.isTrue(isConfirmed(scale));
    assert.isFalse(isConfirmed({ ...scale, confirmation: true }));
    assert.isFalse(isConfirmed({ ...scale, confirmation: "other-app" }));
    assert.isTrue(isConfirmed({ ...scale, confirmation: true, replicas: 1 }));
    assert.isFalse(
      isConfirmed({ _tag: "DeletePod", confirmation: true, target })
    );
  });

  it("keeps protected and other namespaces outside the write surface", () => {
    assert.isTrue(isEligible(scale));
    assert.isFalse(
      isEligible({ ...scale, target: { ...target, name: "console-actions" } })
    );
    assert.isFalse(
      isEligible({ ...scale, target: { ...target, namespace: "kube-system" } })
    );
    assert.isFalse(
      isEligible({
        _tag: "RunSchedule",
        confirmation: true,
        target: { ...target, namespace: "sandbox", name: "factory-reviewer" },
      })
    );
    assert.isTrue(
      isEligible({
        _tag: "RunSchedule",
        confirmation: true,
        target: { ...target, namespace: "sandbox" },
      })
    );
  });

  it("strips RPC-supplied caller and same-origin headers", () => {
    const parser = actionSerialization.makeUnsafe();
    const request = {
      _tag: "Request",
      id: "1",
      tag: "ExecuteAction",
      headers: [
        ["tailscale-user-login", "not-the-operator"],
        ["sec-fetch-site", "same-origin"],
      ],
      payload: scale,
    };
    assert.deepEqual(parser.decode(JSON.stringify([request])), [
      { ...request, headers: [] },
    ]);
  });

  it.effect("scales a matching UID to zero through the scale subresource", () =>
    Effect.gen(function* () {
      const requests: { method: string; path: string }[] = [];
      yield* mutate(
        (request) =>
          Effect.sync(() => {
            requests.push({ method: request.method, path: request.url });
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                metadata: { resourceVersion: "91", uid: target.uid },
              })
            );
          }),
        scale,
        "2026-12-21T00:00:00.000Z"
      );
      assert.deepEqual(requests, [
        {
          method: "GET",
          path: "/apis/apps/v1/namespaces/agents/statefulsets/my-app",
        },
        {
          method: "PATCH",
          path: "/apis/apps/v1/namespaces/agents/statefulsets/my-app/scale",
        },
      ]);
    })
  );

  it.effect("does not patch a replacement workload with the same name", () =>
    Effect.gen(function* () {
      const methods: string[] = [];
      const result = yield* Effect.result(
        mutate(
          (request) =>
            Effect.sync(() => {
              methods.push(request.method);
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  metadata: { resourceVersion: "92", uid: "replacement" },
                })
              );
            }),
          scale,
          "2026-12-21T00:00:00.000Z"
        )
      );
      assert.deepEqual(methods, ["GET"]);
      assert.deepEqual(
        result._tag === "Failure" && result.failure.code,
        "conflict"
      );
    })
  );
});

import { it } from "@effect/vitest";
import { isConfirmed, isEligible } from "@homelab/api/action-policy";
import type { ConsoleAction } from "@homelab/api/actions";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { assert } from "vitest";

import { mutate } from "../server/src/action-kube.ts";

const at = "2026-12-01T00:00:00.000Z";
const id = "00000000-0000-4000-8000-000000000000";
const path =
  "/apis/external-secrets.io/v1/namespaces/sandbox/externalsecrets/demo";
const action: ConsoleAction = {
  _tag: "ResyncExternalSecret",
  confirmation: true,
  target: { name: "demo", namespace: "sandbox", uid: "fixture-uid" },
};
const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

const fixture = (uid = action.target.uid, spec: unknown = {}) => {
  const requests: { body: unknown; method: string; path: string }[] = [];
  const send: Parameters<typeof mutate>[0] = (request) =>
    Effect.gen(function* () {
      requests.push({
        body:
          request.body._tag === "Uint8Array"
            ? yield* decodeJson(
                new TextDecoder().decode(request.body.body)
              ).pipe(Effect.orDie)
            : null,
        method: request.method,
        path: request.url,
      });
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ metadata: { resourceVersion: "17", uid }, spec })
      );
    });
  return { requests, send };
};

it("requires confirmation and rejects namespaces outside the 1Password store scope", () => {
  assert.isTrue(isConfirmed(action));
  assert.isFalse(isConfirmed({ ...action, confirmation: "demo" }));
  assert.isTrue(isEligible(action));
  assert.isFalse(
    isEligible({
      ...action,
      target: { ...action.target, namespace: "default" },
    })
  );
});

it("excludes Console and Factory ExternalSecrets from resync", () => {
  for (const name of ["console", "console-auth", "factory-opencode-auth"]) {
    assert.isFalse(
      isEligible({ ...action, target: { ...action.target, name } })
    );
  }
});

it.effect("uses a UID check and patches only the resync annotation", () =>
  Effect.gen(function* () {
    const { requests, send } = fixture();
    yield* mutate(send, action, at, id);
    assert.deepEqual(requests, [
      { body: null, method: "GET", path },
      {
        body: {
          metadata: {
            annotations: { "force-sync": `${at}/${id}` },
            resourceVersion: "17",
          },
        },
        method: "PATCH",
        path,
      },
    ]);
  })
);

it.effect("does not patch a replaced object or a create-once policy", () =>
  Effect.gen(function* () {
    const replaced = fixture("new-uid");
    const createOnce = fixture(action.target.uid, {
      refreshPolicy: "CreatedOnce",
    });
    const noInterval = fixture(action.target.uid, {
      refreshInterval: "0s",
      refreshPolicy: "Periodic",
    });
    const conflict = yield* Effect.flip(mutate(replaced.send, action, at, id));
    const refused = yield* Effect.flip(mutate(createOnce.send, action, at, id));
    const periodic = yield* Effect.flip(
      mutate(noInterval.send, action, at, id)
    );
    assert.equal(conflict.code, "conflict");
    assert.equal(refused.code, "not-eligible");
    assert.equal(periodic.code, "not-eligible");
    for (const { requests } of [replaced, createOnce, noInterval]) {
      assert.deepEqual(
        requests.map((request) => request.method),
        ["GET"]
      );
    }
  })
);

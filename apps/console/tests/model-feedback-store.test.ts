import { it } from "@effect/vitest";
import type { ModelFeedbackRecord } from "@homelab/api/actions";
import { Effect, Option, Schema } from "effect";
import { HttpClientResponse, UrlParams } from "effect/http";
import { assert, describe } from "vitest";

import { listActionAudit } from "../server/src/action-audit.ts";
import { actionFailure } from "../server/src/action-kube-transport.ts";
import { storeEmailFeedback } from "../server/src/model-feedback-store.ts";

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const feedback = {
  correctLabel: "archive",
  email: {
    from: "sender@example.test",
    snippet: "Private content",
    subject: "Test",
  },
  id: "00000000-0000-4000-8000-000000000000",
  modelVersion: "test-v4",
  predictedLabel: "respond",
} satisfies ModelFeedbackRecord;

const Name = Schema.Struct({
  metadata: Schema.Struct({ name: Schema.String }),
});

const feedbackStore = (failAt?: number) => {
  const posts: unknown[] = [];
  const names = new Set<string>();
  const send: Parameters<typeof storeEmailFeedback>[0] = (request) =>
    Effect.gen(function* () {
      if (request.method === "POST" && request.body._tag === "Uint8Array") {
        assert.equal(
          request.url,
          "/api/v1/namespaces/console-audit/configmaps"
        );
        const item = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Unknown)
        )(new TextDecoder().decode(request.body.body)).pipe(Effect.orDie);
        posts.push(item);
        if (posts.length === failAt) {
          return yield* actionFailure("forbidden");
        }
        const { metadata } = yield* Schema.decodeUnknownEffect(Name)(item).pipe(
          Effect.orDie
        );
        if (names.has(metadata.name)) {
          return yield* actionFailure("conflict");
        }
        names.add(metadata.name);
      }
      assert.deepEqual(
        UrlParams.getFirst(request.urlParams, "labelSelector"),
        request.method === "GET"
          ? Option.some("homelab.gwkline.io/console-audit=true")
          : Option.none()
      );
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ items: [posts[0], posts[2]], metadata: {} })
      );
    });
  return { posts, send };
};

describe("Model feedback storage", () => {
  it.effect("retries a failed save and deduplicates the private example", () =>
    Effect.gen(function* () {
      const { posts, send } = feedbackStore(2);
      for (const result of ["unreachable", "saved", "saved"]) {
        assert.equal(
          yield* storeEmailFeedback(send, "operator", feedback),
          result
        );
      }
      assert.deepEqual(posts[1], posts[4]);
      assert.deepEqual(posts[4], posts[7]);
    })
  );

  it.effect(
    "keeps immutable corrected examples separate from metadata-only audit",
    () =>
      Effect.gen(function* () {
        const { posts, send } = feedbackStore();
        assert.equal(
          yield* storeEmailFeedback(send, "operator", feedback),
          "saved"
        );
        assert.deepInclude(posts[1], {
          data: {
            example: json({
              ...feedback.email,
              label: "archive",
              predicted_label: "respond",
              provenance: {
                actor: "operator",
                id: feedback.id,
                modelVersion: feedback.modelVersion,
                source: "console-operator",
              },
            }),
          },
          immutable: true,
          metadata: {
            labels: { "homelab.gwkline.io/model-feedback": "true" },
            name: `model-feedback-${feedback.id}`,
          },
        });
        const audit = yield* listActionAudit(send);
        assert.sameMembers(
          audit.map(({ phase }) => phase),
          ["requested", "succeeded"]
        );
        assert.notInclude(json(audit), feedback.email.snippet);
      })
  );

  it.effect(
    "does not write feedback when invalid or when the request audit fails",
    () =>
      Effect.gen(function* () {
        const { posts, send } = feedbackStore(1);
        assert.equal(
          yield* storeEmailFeedback(send, "operator", {
            ...feedback,
            correctLabel: feedback.predictedLabel,
          }),
          "invalid"
        );
        assert.isEmpty(posts);
        assert.equal(
          yield* storeEmailFeedback(send, "operator", feedback),
          "audit-unavailable"
        );
        assert.lengthOf(posts, 1);
      })
  );

  it.effect(
    "distinguishes a failed save from a save with a failed audit outcome",
    () =>
      Effect.gen(function* () {
        for (const [failAt, status] of [
          [2, "unreachable"],
          [3, "saved-unaudited"],
        ] as const) {
          const { posts, send } = feedbackStore(failAt);
          assert.equal(
            yield* storeEmailFeedback(send, "operator", feedback),
            status
          );
          assert.lengthOf(posts, 3);
        }
      })
  );
});

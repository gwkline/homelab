import { randomUUID } from "node:crypto";

import type { ModelFeedbackRecord } from "@homelab/api/actions";
import { Clock, Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { appendActionAudit } from "./action-audit.ts";
import type { Transport } from "./action-kube-transport.ts";

const encodeExample = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const storeEmailFeedback = Effect.fnUntraced(function* (
  send: Transport,
  actor: string,
  { correctLabel, email, id, modelVersion, predictedLabel }: ModelFeedbackRecord
) {
  if (correctLabel === predictedLabel) {
    return "invalid" as const;
  }
  const auditId = randomUUID();
  const audit = (phase: "requested" | "succeeded" | "failed" | "unknown") =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      appendActionAudit(send, {
        action: "FlagEmailFeedback",
        actor,
        at: new Date(now).toISOString(),
        correctLabel,
        id: auditId,
        modelVersion,
        phase,
      })
    );
  if (!(yield* Effect.isSuccess(audit("requested")))) {
    return "audit-unavailable" as const;
  }
  const saved = yield* HttpClientRequest.post(
    "/api/v1/namespaces/console-audit/configmaps"
  ).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      apiVersion: "v1",
      data: {
        example: encodeExample({
          ...email,
          label: correctLabel,
          predicted_label: predictedLabel,
          provenance: { actor, id, modelVersion, source: "console-operator" },
        }),
      },
      immutable: true,
      kind: "ConfigMap",
      metadata: {
        labels: { "homelab.gwkline.io/model-feedback": "true" },
        name: `model-feedback-${id}`,
      },
    }),
    send,
    Effect.result
  );
  if (saved._tag === "Failure" && saved.failure.code !== "conflict") {
    yield* audit(
      saved.failure.code === "unknown-outcome" ? "unknown" : "failed"
    ).pipe(Effect.ignore);
    return "unreachable" as const;
  }
  const audited = yield* Effect.isSuccess(audit("succeeded"));
  return audited ? ("saved" as const) : ("saved-unaudited" as const);
});

import { randomUUID } from "node:crypto";

import { ActionActor } from "@homelab/api/actions";
import type { AuditEntry, StartHermesTask } from "@homelab/api/actions";
import { Clock, Effect } from "effect";

import { appendActionAudit } from "./action-audit.ts";
import { actionFailure } from "./action-kube-transport.ts";
import type { Transport } from "./action-kube-transport.ts";
import type { hermesRuns } from "./hermes-runs.ts";

export const hermesActions = (
  actors: ReadonlySet<string>,
  send: Transport,
  hermes: Effect.Success<typeof hermesRuns>
) => {
  const operator = Effect.gen(function* () {
    const actor = yield* ActionActor;
    if (!actors.has(actor)) {
      return yield* actionFailure("forbidden");
    }
    return actor;
  });
  const now = Effect.map(Clock.currentTimeMillis, (ms) =>
    new Date(ms).toISOString()
  );
  return {
    ListHermesRuns: () => Effect.andThen(operator, hermes.list),
    StartHermesTask: Effect.fnUntraced(function* ({
      confirmation,
      task,
    }: StartHermesTask) {
      const actor = yield* operator;
      if (!confirmation) {
        return yield* actionFailure("confirmation-required");
      }
      const prompt = yield* hermes.resolve(task);
      const entry: AuditEntry = {
        action: task._tag === "Rerun" ? "RerunHermesTask" : "StartHermesTask",
        actor,
        at: yield* now,
        id: randomUUID(),
        phase: "requested",
        target: { name: "hermes", namespace: "agents", uid: "hermes" },
      };
      yield* appendActionAudit(send, entry);
      const result = yield* Effect.result(hermes.start(prompt, entry.id));
      let phase: AuditEntry["phase"] = "succeeded";
      if (result._tag === "Failure") {
        phase =
          result.failure.code === "unknown-outcome" ? "unknown" : "failed";
      }
      yield* appendActionAudit(send, { ...entry, at: yield* now, phase }).pipe(
        Effect.mapError(() => actionFailure("unknown-outcome"))
      );
      return result._tag === "Success" ? result.success : yield* result.failure;
    }, Effect.uninterruptible),
  };
};

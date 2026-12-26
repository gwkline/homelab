import { it } from "@effect/vitest";
import type { AuditEntry } from "@homelab/api/actions";
import type { ReleaseChange } from "@homelab/api/training";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeTrainingFixture } from "../server/src/training-fixture.ts";
import {
  TrainingSource,
  TrainingSourceUnconfigured,
} from "../server/src/training-source.ts";
import { wordDiff } from "../web/src/training/word-diff.ts";

const promote: ReleaseChange = {
  action: "promote",
  confirmation: true,
  expectedServingRunId: "email-v4",
  model: "email-classifier",
  runId: "email-v5",
};

it.effect("promotes, audits and rolls back a gated run", () =>
  Effect.gen(function* () {
    const audit: AuditEntry[] = [];
    const source = makeTrainingFixture(audit);
    expect(yield* source.change("operator", promote)).toBe("applied");
    expect(yield* source.change("operator", promote)).toBe("conflict");
    expect(
      yield* source.change("operator", {
        ...promote,
        action: "rollback",
        expectedServingRunId: "email-v5",
        runId: "email-v4",
      })
    ).toBe("applied");
    expect(audit.map((entry) => `${entry.action}:${entry.phase}`)).toEqual([
      "RollbackModel:succeeded",
      "RollbackModel:requested",
      "PromoteModel:succeeded",
      "PromoteModel:requested",
    ]);
  })
);

it.effect("refuses ineligible runs without recording them", () =>
  Effect.gen(function* () {
    const audit: AuditEntry[] = [];
    const source = makeTrainingFixture(audit);
    const voice = {
      ...promote,
      expectedServingRunId: "voice-v3",
      model: "gavin-voice",
    } as const;
    for (const change of [
      { ...voice, runId: "voice-v9" },
      { ...voice, runId: "email-v5" },
      { ...promote, runId: "email-v4" },
      { ...promote, action: "rollback" } as const,
    ]) {
      expect(yield* source.change("operator", change)).toBe("not-eligible");
    }
    expect(audit).toEqual([]);
  })
);

it.effect("reports no data when no run source is connected", () =>
  Effect.gen(function* () {
    const source = yield* TrainingSource;
    expect(yield* source.read).toEqual({ _tag: "unconfigured" });
    expect(yield* source.change("operator", promote)).toBe("unconfigured");
  }).pipe(Effect.provide(TrainingSourceUnconfigured))
);

it("marks only the words that differ between two outputs", () => {
  const { after, before } = wordDiff(
    "I can do Thursday",
    "I can make Thursday"
  );
  const changed = (parts: typeof before) =>
    parts.filter((part) => part.changed).map((part) => part.text.trim());
  expect(changed(before)).toEqual(["do"]);
  expect(changed(after)).toEqual(["make"]);
});

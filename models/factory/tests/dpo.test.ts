import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { exportDpo, preferencePairs, toPreferenceJsonl } from "../src/dpo.ts";
import type { DraftEdit, Prediction } from "../src/records.ts";
import { InMemoryOutcomeStore, OutcomeStore } from "../src/store.ts";

const edit: DraftEdit = {
  id: "edit-1",
  predictionId: "prediction",
  editedAt: 100,
  prompt: "Please reply to the invitation.",
  originalDraft: "No, sorry.",
  editedDraft: "Thanks for thinking of me. I'll be there!",
};

it("filters whitespace-only changes, blank drafts and small edits, and keeps the latest substantive duplicate", () => {
  const latest = {
    ...edit,
    id: "edit-2",
    editedAt: 101,
    prompt: ` ${edit.prompt} `,
    editedDraft: "Thank you! See you there next Tuesday.",
  };
  const edits = [
    latest,
    { ...edit, id: "blank", editedAt: 102, editedDraft: "  " },
    {
      ...edit,
      id: "no-op",
      editedAt: 103,
      editedDraft: `\n${edit.originalDraft}  `,
    },
    { ...edit, id: "tiny", editedAt: 104, editedDraft: "No, sorry!" },
    edit,
  ];
  const pairs = preferencePairs(edits);
  expect(pairs).toHaveLength(1);
  expect(pairs[0]).toMatchObject({
    prompt: latest.prompt,
    chosen: latest.editedDraft,
    rejected: edit.originalDraft,
    metadata: {
      draftEditId: latest.id,
      predictionId: edit.predictionId,
      editedAt: 101,
    },
  });
  expect(toPreferenceJsonl(pairs)).toEqual(`${JSON.stringify(pairs[0])}\n`);
  expect(preferencePairs([edit], { minDistance: 1, minRatio: 1 })).toEqual([]);
  expect(toPreferenceJsonl([])).toBe("");
});

it.effect(
  "exports from the store within the requested time range and rejects invalid filters",
  () =>
    Effect.gen(function* testStoreExport() {
      const store = yield* OutcomeStore;
      const prediction: Prediction = {
        id: edit.predictionId,
        artifactId: null,
        messageId: "draft",
        taskId: "gavin-voice",
        predictedAt: 1,
        predicted: "draft",
        senderDomain: null,
        modelVersion: "v1",
        respondScore: null,
      };
      yield* store.recordPrediction(prediction);
      yield* store.recordDraftEdit(edit);
      const range = { from: 0, through: 100 };
      expect(yield* exportDpo(range)).toEqual(
        toPreferenceJsonl(preferencePairs([edit]))
      );
      expect(yield* exportDpo({ ...range, through: 10 })).toBe("");
      const badOptions = yield* Effect.result(
        exportDpo(range, { minDistance: -1, minRatio: 0 })
      );
      expect(badOptions._tag).toBe("Failure");
    }).pipe(Effect.provide(InMemoryOutcomeStore))
);

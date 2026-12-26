import { Effect, Schema } from "effect";

import type { DraftEdit, TimeRange } from "./records.ts";
import { Probability } from "./specs.ts";
import { OutcomeStore } from "./store.ts";

const ExportOptionsSchema = Schema.Struct({
  minDistance: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  minRatio: Probability,
});
type ExportOptions = typeof ExportOptionsSchema.Type;

const defaults: ExportOptions = { minDistance: 4, minRatio: 0.05 };
const normalize = (text: string): string =>
  text.normalize("NFC").trim().replaceAll(/\s+/gu, " ");

const distance = (
  left: readonly string[],
  right: readonly string[]
): number => {
  const [shorter, longer] =
    left.length <= right.length ? [left, right] : [right, left];
  let previous = Array.from(
    { length: shorter.length + 1 },
    (_, index) => index
  );
  for (const [index, char] of longer.entries()) {
    const current = [index + 1];
    for (const [column, other] of shorter.entries()) {
      current.push(
        Math.min(
          (previous[column + 1] ?? Infinity) + 1,
          (current[column] ?? Infinity) + 1,
          (previous[column] ?? Infinity) + (char === other ? 0 : 1)
        )
      );
    }
    previous = current;
  }
  return previous[shorter.length] ?? 0;
};

export interface PreferencePair {
  readonly prompt: string;
  readonly chosen: string;
  readonly rejected: string;
  readonly metadata: {
    readonly draftEditId: string;
    readonly predictionId: string;
    readonly editedAt: number;
    readonly editDistance: number;
    readonly editRatio: number;
  };
}

export const preferencePairs = (
  edits: readonly DraftEdit[],
  options: ExportOptions = defaults
): readonly PreferencePair[] => {
  const pairs = new Map<string, PreferencePair>();
  for (const edit of edits) {
    const prompt = normalize(edit.prompt);
    const original = normalize(edit.originalDraft);
    const final = normalize(edit.editedDraft);
    if (
      prompt.length === 0 ||
      original.length === 0 ||
      final.length === 0 ||
      original === final
    ) {
      continue;
    }
    const key = JSON.stringify([prompt, original]);
    const existing = pairs.get(key);
    if (
      existing !== undefined &&
      (existing.metadata.editedAt > edit.editedAt ||
        (existing.metadata.editedAt === edit.editedAt &&
          existing.metadata.draftEditId >= edit.id))
    ) {
      continue;
    }
    const before = [...original];
    const after = [...final];
    const editDistance = distance(before, after);
    const editRatio = editDistance / Math.max(before.length, after.length);
    if (editDistance < options.minDistance || editRatio < options.minRatio) {
      continue;
    }
    pairs.set(key, {
      chosen: edit.editedDraft,
      metadata: {
        draftEditId: edit.id,
        editDistance,
        editRatio,
        editedAt: edit.editedAt,
        predictionId: edit.predictionId,
      },
      prompt: edit.prompt,
      rejected: edit.originalDraft,
    });
  }
  return [...pairs.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([, pair]) => pair);
};

export const toPreferenceJsonl = (pairs: readonly PreferencePair[]): string =>
  pairs.map((pair) => `${JSON.stringify(pair)}\n`).join("");

export const exportDpo = Effect.fn("ModelFactory.exportDpo")(
  function* exportDpo(range: TimeRange, options: ExportOptions = defaults) {
    const validated =
      yield* Schema.decodeUnknownEffect(ExportOptionsSchema)(options);
    const store = yield* OutcomeStore;
    const edits = yield* store.listDraftEdits(range);
    return toPreferenceJsonl(preferencePairs(edits, validated));
  }
);

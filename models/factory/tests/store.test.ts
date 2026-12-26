import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { Effect, Layer, Schema } from "effect";
import { expect } from "vitest";

import type { ArtifactRecord } from "../src/promote.ts";
import type { DraftEdit, Outcome, Prediction } from "../src/records.ts";
import {
  InMemoryOutcomeStore,
  OutcomeStore,
  PostgresOutcomeStore,
} from "../src/store.ts";

const artifact: ArtifactRecord = {
  artifactId: "artifact",
  taskId: "gavin-voice",
  modelVersion: "v1",
  parentArtifactId: null,
  datasetDigest: `sha256:${"a".repeat(64)}`,
  specDigest: `sha256:${"b".repeat(64)}`,
  gitSha: "c".repeat(40),
  registryNamespace: "personal-models/gavin-voice",
  stage: "shadow",
  createdAt: 100,
  stageStartedAt: 100,
  metrics: {},
};
const prediction: Prediction = {
  id: "prediction",
  taskId: "gavin-voice",
  modelVersion: "v1",
  artifactId: artifact.artifactId,
  messageId: "draft",
  predictedAt: 150,
  predicted: "draft",
  senderDomain: null,
  respondScore: null,
};
const edit: DraftEdit = {
  id: "edit",
  predictionId: prediction.id,
  prompt: "Reply",
  originalDraft: "Before",
  editedDraft: "After",
  editedAt: 200,
};
const outcome: Outcome = {
  predictionId: prediction.id,
  label: "accepted",
  observedAt: 200,
};
const range = { from: 0, through: 200 };
const canary = { ...artifact, stage: "canary" as const, stageStartedAt: 200 };
const tableRecords = [
  ["model_artifacts", canary],
  ["model_predictions", prediction],
  ["model_draft_edits", edit],
  ["model_outcomes", outcome],
] as const;

it.effect(
  "enforces references, bounds reads, deduplicates writes and rejects stale registry transitions",
  () =>
    Effect.gen(function* testInMemory() {
      const store = yield* OutcomeStore;
      expect(yield* store.getArtifact(artifact.artifactId)).toBeNull();
      expect(
        (yield* Effect.result(store.recordPrediction(prediction)))._tag
      ).toBe("Failure");
      expect(yield* store.registerArtifact(artifact)).toBe(true);
      expect(
        yield* store.registerArtifact({
          ...artifact,
          artifactId: "duplicate-version",
        })
      ).toBe(false);
      expect(yield* store.saveTransition(artifact, canary)).toBe(true);
      expect(yield* store.saveTransition(artifact, canary)).toBe(false);
      expect(yield* store.getArtifact(artifact.artifactId)).toEqual(canary);
      expect(yield* store.recordPrediction(prediction)).toBe(true);
      expect(yield* store.recordPrediction(prediction)).toBe(false);
      expect(yield* store.recordDraftEdit(edit)).toBe(true);
      expect(yield* store.recordOutcome(outcome)).toBe(true);
      expect(yield* store.recordOutcome(outcome)).toBe(false);
      expect(yield* store.listPredictions("gavin-voice", range)).toEqual([
        prediction,
      ]);
      expect(yield* store.listPredictions("email-classifier", range)).toEqual(
        []
      );
      expect(yield* store.listDraftEdits(range)).toEqual([edit]);
      expect(yield* store.listOutcomes("gavin-voice", range, 199)).toEqual([]);
      expect(yield* store.listOutcomes("gavin-voice", range, 200)).toEqual([
        outcome,
      ]);
    }).pipe(Effect.provide(InMemoryOutcomeStore))
);

it.effect(
  "Postgres uses parameterized writes, guarded stage updates and schema-checked reads",
  () => {
    const fake = fakePostgres(({ text: query }) => {
      if (!query.startsWith("SELECT")) {
        return { _tag: "rows", columns: [{ name: "id" }], rows: [["written"]] };
      }
      const record = tableRecords.find(([table]) =>
        query.includes(`FROM ${table}`)
      )?.[1];
      return {
        _tag: "rows",
        columns: [{ name: "data" }],
        rows: [[JSON.stringify(record)]],
      };
    });

    return Effect.gen(function* testPostgres() {
      const store = yield* OutcomeStore;
      expect(yield* store.registerArtifact(artifact)).toBe(true);
      expect(yield* store.saveTransition(artifact, canary)).toBe(true);
      expect(yield* store.getArtifact(artifact.artifactId)).toEqual(canary);
      expect(yield* store.recordPrediction(prediction)).toBe(true);
      expect(yield* store.recordDraftEdit(edit)).toBe(true);
      expect(yield* store.recordOutcome(outcome)).toBe(true);
      expect(yield* store.listPredictions("gavin-voice", range)).toEqual([
        prediction,
      ]);
      expect(yield* store.listDraftEdits(range)).toEqual([edit]);
      expect(yield* store.listOutcomes("gavin-voice", range, 200)).toEqual([
        outcome,
      ]);

      const queries = fake.queries();
      expect(queries[1]?.text).toContain("AND data = $3::jsonb");
      expect(queries[3]).toMatchObject({
        text: expect.stringContaining("ON CONFLICT (id) DO NOTHING"),
        parameters: [prediction.id, expect.any(String)],
      });
      const parameter = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(queries[3]?.parameters[1]);
      expect(parameter).toEqual(prediction);
      expect(queries[8]?.text).toContain("JOIN model_predictions");
    }).pipe(
      Effect.provide(PostgresOutcomeStore.pipe(Layer.provide(fakeLayer(fake))))
    );
  }
);

it.effect(
  "Postgres rejects malformed stored documents and preserves database errors",
  () => {
    const fake = fakePostgres(({ text: query }) =>
      query.startsWith("SELECT")
        ? { _tag: "rows", columns: [{ name: "data" }], rows: [["{}"]] }
        : { _tag: "error", code: "23503", message: "missing reference" }
    );
    return Effect.gen(function* testMalformedRows() {
      const store = yield* OutcomeStore;
      expect((yield* Effect.result(store.getArtifact("broken")))._tag).toBe(
        "Failure"
      );
      expect((yield* Effect.result(store.recordDraftEdit(edit)))._tag).toBe(
        "Failure"
      );
    }).pipe(
      Effect.provide(PostgresOutcomeStore.pipe(Layer.provide(fakeLayer(fake))))
    );
  }
);

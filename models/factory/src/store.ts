// oxlint-disable max-classes-per-file -- The in-memory adapter's typed error is part of the store contract.
import { Postgres } from "@homelab/pg/postgres";
import { Context, Effect, Layer, Ref, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import { ArtifactRecordSchema } from "./promote.ts";
import type { ArtifactRecord } from "./promote.ts";
import {
  DraftEditSchema,
  OutcomeSchema,
  PredictionSchema,
  inRange,
} from "./records.ts";
import type { DraftEdit, Outcome, Prediction, TimeRange } from "./records.ts";
import type { TaskId } from "./specs.ts";

type StoreError = SqlError | Schema.SchemaError | MissingReference;
type StoreEffect<A> = Effect.Effect<A, StoreError>;

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class MissingReference extends Schema.TaggedError<MissingReference>()(
  "MissingReference",
  {
    id: Schema.String,
  }
) {}

interface OutcomeStoreShape {
  readonly registerArtifact: (artifact: ArtifactRecord) => StoreEffect<boolean>;
  readonly getArtifact: (id: string) => StoreEffect<ArtifactRecord | null>;
  readonly saveTransition: (
    previous: ArtifactRecord,
    next: ArtifactRecord
  ) => StoreEffect<boolean>;
  readonly recordPrediction: (prediction: Prediction) => StoreEffect<boolean>;
  readonly listPredictions: (
    task: TaskId,
    range: TimeRange
  ) => StoreEffect<readonly Prediction[]>;
  readonly recordDraftEdit: (edit: DraftEdit) => StoreEffect<boolean>;
  readonly listDraftEdits: (
    range: TimeRange
  ) => StoreEffect<readonly DraftEdit[]>;
  readonly recordOutcome: (outcome: Outcome) => StoreEffect<boolean>;
  readonly recordOutcomesInCommit: (
    outcomes: readonly Outcome[]
  ) => StoreEffect<boolean>;
  readonly listOutcomes: (
    task: TaskId,
    predictionRange: TimeRange,
    asOf: number
  ) => StoreEffect<readonly Outcome[]>;
}

export class OutcomeStore extends Context.Service<
  OutcomeStore,
  OutcomeStoreShape
>()("homelab/model-factory/OutcomeStore") {}

const artifactJson = Schema.fromJsonString(ArtifactRecordSchema);
const predictionJson = Schema.fromJsonString(PredictionSchema);
const editJson = Schema.fromJsonString(DraftEditSchema);
const outcomeJson = Schema.fromJsonString(OutcomeSchema);
const encodeArtifact = Schema.encodeEffect(artifactJson);
const encodePrediction = Schema.encodeEffect(predictionJson);
const encodeEdit = Schema.encodeEffect(editJson);
const encodeOutcome = Schema.encodeEffect(outcomeJson);
const encodeOutcomeBatch = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(OutcomeSchema))
);
const decodeOutcomeBatch = Schema.decodeEffect(Schema.Array(OutcomeSchema));
const decodeArtifacts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: artifactJson }))
);
const decodePredictions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: predictionJson }))
);
const decodeEdits = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: editJson }))
);
const decodeOutcomes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: outcomeJson }))
);
const contents = <A>(rows: readonly { readonly data: A }[]): readonly A[] =>
  rows.map(({ data }) => data);

const transitionRecord = (
  previous: ArtifactRecord,
  next: ArtifactRecord
): ArtifactRecord => ({
  ...previous,
  metrics: next.metrics,
  stage: next.stage,
  stageStartedAt: next.stageStartedAt,
});

export const makePostgresOutcomeStore = Effect.gen(
  function* makePostgresOutcomeStore() {
    const { sql } = yield* Postgres;
    return OutcomeStore.of({
      getArtifact: (id) =>
        sql`SELECT data::text AS data FROM model_artifacts WHERE id = ${id}`.pipe(
          Effect.flatMap(decodeArtifacts),
          Effect.map((rows) => rows[0]?.data ?? null)
        ),
      listDraftEdits: (range) =>
        sql`SELECT data::text AS data FROM model_draft_edits
      WHERE edited_at BETWEEN ${range.from} AND ${range.through}
      ORDER BY edited_at, id`.pipe(
          Effect.flatMap(decodeEdits),
          Effect.map(contents)
        ),
      listOutcomes: (task, predictionRange, asOf) =>
        sql`SELECT o.data::text AS data
      FROM model_outcomes o JOIN model_predictions p ON p.id = o.id
      WHERE p.task_id = ${task} AND p.predicted_at BETWEEN ${predictionRange.from} AND ${predictionRange.through}
        AND o.observed_at <= ${asOf}
      ORDER BY o.observed_at, o.id`.pipe(
          Effect.flatMap(decodeOutcomes),
          Effect.map(contents)
        ),
      listPredictions: (task, range) =>
        sql`SELECT data::text AS data FROM model_predictions
      WHERE task_id = ${task} AND predicted_at BETWEEN ${range.from} AND ${range.through}
      ORDER BY predicted_at, id`.pipe(
          Effect.flatMap(decodePredictions),
          Effect.map(contents)
        ),
      recordDraftEdit: (edit) =>
        encodeEdit(edit).pipe(
          Effect.flatMap(
            (data) =>
              sql`INSERT INTO model_draft_edits (id, data) VALUES (${edit.id}, ${data}::jsonb)
          ON CONFLICT (id) DO NOTHING RETURNING id`
          ),
          Effect.map((rows) => rows.length === 1)
        ),
      recordOutcome: (outcome) =>
        encodeOutcome(outcome).pipe(
          Effect.flatMap(
            (data) =>
              sql`INSERT INTO model_outcomes (id, data) VALUES (${outcome.predictionId}, ${data}::jsonb)
          ON CONFLICT (id) DO NOTHING RETURNING id`
          ),
          Effect.map((rows) => rows.length === 1)
        ),
      recordOutcomesInCommit: (outcomes) =>
        encodeOutcomeBatch(outcomes).pipe(
          Effect.flatMap(
            (data) =>
              sql`INSERT INTO model_outcomes (id, data)
                SELECT item->>'predictionId', item FROM jsonb_array_elements(${data}::jsonb) AS batch(item)
                ON CONFLICT (id) DO NOTHING RETURNING id`
          ),
          Effect.map((rows) => rows.length === outcomes.length)
        ),
      recordPrediction: (record) =>
        encodePrediction(record).pipe(
          Effect.flatMap(
            (data) =>
              sql`INSERT INTO model_predictions (id, data) VALUES (${record.id}, ${data}::jsonb)
          ON CONFLICT (id) DO NOTHING RETURNING id`
          ),
          Effect.map((rows) => rows.length === 1)
        ),
      registerArtifact: (artifact) =>
        encodeArtifact(artifact).pipe(
          Effect.flatMap(
            (data) =>
              sql`INSERT INTO model_artifacts (id, data) VALUES (${artifact.artifactId}, ${data}::jsonb)
          ON CONFLICT DO NOTHING RETURNING id`
          ),
          Effect.map((rows) => rows.length === 1)
        ),
      saveTransition: Effect.fnUntraced(
        function* saveTransition(previous, next) {
          const expected = yield* encodeArtifact(previous);
          const data = yield* encodeArtifact(transitionRecord(previous, next));
          const rows =
            yield* sql`UPDATE model_artifacts SET data = ${data}::jsonb
        WHERE id = ${previous.artifactId} AND data = ${expected}::jsonb RETURNING id`;
          return rows.length === 1;
        }
      ),
    });
  }
);

export const PostgresOutcomeStore = Layer.effect(
  OutcomeStore,
  makePostgresOutcomeStore
);

interface MemoryState {
  readonly artifacts: ReadonlyMap<string, ArtifactRecord>;
  readonly predictions: ReadonlyMap<string, Prediction>;
  readonly edits: ReadonlyMap<string, DraftEdit>;
  readonly outcomes: ReadonlyMap<string, Outcome>;
}
const initialState = (): MemoryState => ({
  artifacts: new Map(),
  edits: new Map(),
  outcomes: new Map(),
  predictions: new Map(),
});

const put = <A>(
  entries: ReadonlyMap<string, A>,
  id: string,
  record: A
): ReadonlyMap<string, A> => new Map(entries).set(id, record);

const sameArtifact = (
  current: ArtifactRecord | undefined,
  expected: ArtifactRecord
): boolean => {
  if (current === undefined) {
    return false;
  }
  const ordered = (record: ArtifactRecord) =>
    Object.entries({
      ...record,
      metrics: Object.entries(record.metrics).toSorted(),
    }).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(ordered(current)) === JSON.stringify(ordered(expected));
};

const ensure = (
  id: string,
  present: boolean
): Effect.Effect<void, MissingReference> =>
  present ? Effect.void : Effect.fail(new MissingReference({ id }));

export const makeInMemoryOutcomeStore = Effect.gen(
  function* makeInMemoryOutcomeStore() {
    const ref = yield* Ref.make(initialState());
    return OutcomeStore.of({
      getArtifact: (id) =>
        Ref.get(ref).pipe(
          Effect.map(({ artifacts }) => artifacts.get(id) ?? null)
        ),
      listDraftEdits: (range) =>
        Ref.get(ref).pipe(
          Effect.map(({ edits }) =>
            [...edits.values()]
              .filter(({ editedAt }) => inRange(editedAt, range))
              .toSorted(
                (a, b) => a.editedAt - b.editedAt || a.id.localeCompare(b.id)
              )
          )
        ),
      listOutcomes: (task, range, asOf) =>
        Ref.get(ref).pipe(
          Effect.map(({ predictions, outcomes }) =>
            [...outcomes.values()]
              .filter((outcome) => {
                const prediction = predictions.get(outcome.predictionId);
                return (
                  prediction?.taskId === task &&
                  inRange(prediction.predictedAt, range) &&
                  outcome.observedAt <= asOf
                );
              })
              .toSorted(
                (a, b) =>
                  a.observedAt - b.observedAt ||
                  a.predictionId.localeCompare(b.predictionId)
              )
          )
        ),
      listPredictions: (task, range) =>
        Ref.get(ref).pipe(
          Effect.map(({ predictions }) =>
            [...predictions.values()]
              .filter((p) => p.taskId === task && inRange(p.predictedAt, range))
              .toSorted(
                (a, b) =>
                  a.predictedAt - b.predictedAt || a.id.localeCompare(b.id)
              )
          )
        ),
      recordDraftEdit: Effect.fnUntraced(function* recordDraftEdit(input) {
        const record =
          yield* Schema.decodeUnknownEffect(DraftEditSchema)(input);
        const { predictions } = yield* Ref.get(ref);
        yield* ensure(
          record.predictionId,
          predictions.has(record.predictionId)
        );
        return yield* Ref.modify(ref, (state) =>
          state.edits.has(record.id)
            ? [false, state]
            : [true, { ...state, edits: put(state.edits, record.id, record) }]
        );
      }),
      recordOutcome: Effect.fnUntraced(function* recordOutcome(input) {
        const record = yield* Schema.decodeUnknownEffect(OutcomeSchema)(input);
        const { predictions } = yield* Ref.get(ref);
        yield* ensure(
          record.predictionId,
          predictions.has(record.predictionId)
        );
        return yield* Ref.modify(ref, (state) =>
          state.outcomes.has(record.predictionId)
            ? [false, state]
            : [
                true,
                {
                  ...state,
                  outcomes: put(state.outcomes, record.predictionId, record),
                },
              ]
        );
      }),
      recordOutcomesInCommit: (input) =>
        decodeOutcomeBatch(input).pipe(
          Effect.flatMap((records) =>
            Ref.modify(
              ref,
              (
                state
              ): [Effect.Effect<boolean, MissingReference>, MemoryState] => {
                const outcomes = new Map(state.outcomes);
                for (const record of records) {
                  const { predictionId } = record;
                  if (!state.predictions.has(predictionId)) {
                    return [
                      Effect.fail(new MissingReference({ id: predictionId })),
                      state,
                    ];
                  }
                  if (outcomes.has(predictionId)) {
                    return [Effect.succeed(false), state];
                  }
                  outcomes.set(predictionId, record);
                }
                return [Effect.succeed(true), { ...state, outcomes }];
              }
            ).pipe(Effect.flatten)
          )
        ),
      recordPrediction: Effect.fnUntraced(function* recordPrediction(input) {
        const record =
          yield* Schema.decodeUnknownEffect(PredictionSchema)(input);
        const { artifacts } = yield* Ref.get(ref);
        if (record.artifactId !== null) {
          yield* ensure(record.artifactId, artifacts.has(record.artifactId));
        }
        return yield* Ref.modify(ref, (state) =>
          state.predictions.has(record.id)
            ? [false, state]
            : [
                true,
                {
                  ...state,
                  predictions: put(state.predictions, record.id, record),
                },
              ]
        );
      }),
      registerArtifact: Effect.fnUntraced(function* registerArtifact(record) {
        const artifact =
          yield* Schema.decodeUnknownEffect(ArtifactRecordSchema)(record);
        const { artifactId: id, parentArtifactId: parent } = artifact;
        return yield* Ref.modify(
          ref,
          (state): [Effect.Effect<boolean, MissingReference>, MemoryState] => {
            if (
              state.artifacts.has(id) ||
              [...state.artifacts.values()].some(
                (a) =>
                  a.taskId === artifact.taskId &&
                  a.modelVersion === artifact.modelVersion
              )
            ) {
              return [Effect.succeed(false), state];
            }
            if (parent !== null && !state.artifacts.has(parent)) {
              return [Effect.fail(new MissingReference({ id: parent })), state];
            }
            return [
              Effect.succeed(true),
              { ...state, artifacts: put(state.artifacts, id, artifact) },
            ];
          }
        ).pipe(Effect.flatten);
      }),
      saveTransition: Effect.fnUntraced(
        function* saveTransition(previous, next) {
          const record = yield* Schema.decodeUnknownEffect(
            ArtifactRecordSchema
          )(transitionRecord(previous, next));
          return yield* Ref.modify(ref, (state) =>
            sameArtifact(state.artifacts.get(previous.artifactId), previous)
              ? [
                  true,
                  {
                    ...state,
                    artifacts: put(state.artifacts, record.artifactId, record),
                  },
                ]
              : [false, state]
          );
        }
      ),
    });
  }
);

export const InMemoryOutcomeStore = Layer.effect(
  OutcomeStore,
  makeInMemoryOutcomeStore
);

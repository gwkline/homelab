import {
  PersonalDeskResponse,
  PersonalDeskState,
  PersonalItemKind,
  PersonalItemStatus,
} from "@homelab/api/personal";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

export const Draft = Schema.Struct({
  counterparty: Schema.String,
  dueDate: Schema.String,
  kind: PersonalItemKind,
  note: Schema.String,
  status: PersonalItemStatus,
  title: Schema.String,
});
export type Draft = typeof Draft.Type;

export const emptyDraft: Draft = {
  counterparty: "",
  dueDate: "",
  kind: "decision",
  note: "",
  status: "open",
  title: "",
};

export const KindFilter = Schema.Union([
  Schema.Literal("all"),
  PersonalItemKind,
]);
export const StatusFilter = Schema.Union([
  Schema.Literal("all"),
  PersonalItemStatus,
]);

export const DeskReading = Schema.Struct({
  desk: Schema.NullOr(PersonalDeskResponse),
  reason: Schema.NullOr(Schema.String),
  state: Schema.Union([Schema.Literal("loading"), PersonalDeskState]),
});
export type DeskReading = typeof DeskReading.Type;

export const Model = Schema.Struct({
  busy: Schema.Boolean,
  draft: Draft,
  error: Schema.NullOr(Schema.String),
  filterRevision: Schema.Finite,
  kind: KindFilter,
  reading: DeskReading,
  status: StatusFilter,
});
export type Model = typeof Model.Type;

const SaveResult = Schema.Union([
  Schema.Struct({ state: Schema.Literal("saved") }),
  Schema.Struct({
    reason: Schema.String,
    state: Schema.Literals(["input-invalid", "invalid", "unavailable"]),
  }),
]);
export type SaveResult = typeof SaveResult.Type;

export const Message = UiSchema.TaggedEnum({
  ClearedFilters: {},
  DeskRead: { reading: DeskReading },
  DraftKindChanged: { kind: PersonalItemKind },
  DraftStatusChanged: { status: PersonalItemStatus },
  DraftTextChanged: {
    field: Schema.Literals(["counterparty", "dueDate", "note", "title"]),
    value: Schema.String,
  },
  ItemReviewed: { id: Schema.String },
  ItemStatusChanged: { id: Schema.String, status: PersonalItemStatus },
  KindFiltered: { kind: KindFilter },
  Refreshed: {},
  Saved: { created: Schema.Boolean, result: SaveResult },
  StatusFiltered: { status: StatusFilter },
  Submitted: {},
});

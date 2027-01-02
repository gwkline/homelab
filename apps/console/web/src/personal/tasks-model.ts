import { PersonalTask } from "@homelab/personal-tasks/types";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Mutation, Problem } from "./records-client.ts";
import { FieldEdit, Fields } from "./records-view.ts";

export const Tasks = Schema.Array(PersonalTask);
export const Model = Schema.Struct({
  action: Fields,
  busy: Schema.Boolean,
  draft: Fields,
  draftKey: Schema.NullOr(Schema.String),
  problem: Schema.NullOr(Problem),
  selected: Schema.NullOr(Schema.String),
  task: Schema.NullOr(PersonalTask),
  tasks: Schema.NullOr(Tasks),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ActionEdited: FieldEdit,
  Closed: {},
  Created: {},
  DraftEdited: FieldEdit,
  Failed: { problem: Problem },
  Inspected: { id: Schema.String },
  Invalid: {},
  Listed: { tasks: Tasks },
  Mutated: { created: Schema.Boolean },
  MutationRequested: { mutation: Mutation },
  Refreshed: {},
  TaskRead: { task: PersonalTask },
});
export type Message = typeof Message.Type;

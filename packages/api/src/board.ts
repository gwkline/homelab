import { Schema } from "effect";

export const Scope = Schema.Literals(["home", "work"]);
const Id = Schema.String.check(Schema.isPattern(/^\d{1,24}$/u));
export const BoardChannel = Schema.String.check(
  Schema.isPattern(/^[\w-]+(?:\/[\w-]+)*$/u),
  Schema.isMaxLength(100)
);
export const BoardText = Schema.String.check(
  Schema.isPattern(/\S/u),
  Schema.isMaxLength(4000)
);
const Operation = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list") }),
  Schema.Struct({ id: Id, kind: Schema.Literal("thread") }),
  Schema.Struct({
    channel: BoardChannel,
    kind: Schema.Literal("create"),
    text: BoardText,
  }),
  Schema.Struct({ id: Id, kind: Schema.Literal("reply"), text: BoardText }),
]);
export const BoardRequest = Schema.Struct({
  operation: Operation,
  scope: Scope,
});

const Post = Schema.Struct({
  by: Schema.Struct({ actor: Schema.String }),
  channel: Schema.String,
  createdAt: Schema.String,
  id: Id,
  text: Schema.String,
});
const Task = Schema.Struct({
  ...Post.fields,
  task: Schema.Struct({
    claim: Schema.NullOr(
      Schema.Struct({ actor: Schema.String, until: Schema.String })
    ),
    for: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
    result: Schema.NullOr(Schema.String),
    state: Schema.String,
  }),
});
export const List = Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ message: Task, replies: Schema.Finite })),
});
export const Thread = Schema.Struct({
  message: Task,
  replies: Schema.Array(Post),
});

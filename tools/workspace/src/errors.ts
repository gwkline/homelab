import { Data, Schema } from "effect";

// Every way the workspace plumbing can fail before it reaches git. A missing
// or unreadable token file is not one of them: the old library treated it as
// "no token" and fell back to the environment. These kinds are the failures
// that stop the setup rather than a repo operation the caller keeps going
// past.
export const WorkspaceErrorKindSchema = Schema.Literals([
  "decode",
  "io",
  "git",
]);
export type WorkspaceErrorKind = typeof WorkspaceErrorKindSchema.Type;

// Messages name the operation, never the token, the token file's contents or
// a child's captured output: those are the places a credential would be.
export class WorkspaceError extends Data.TaggedError("WorkspaceError")<{
  readonly kind: WorkspaceErrorKind;
  readonly message: string;
}> {}

export const workspaceError = (
  kind: WorkspaceErrorKind,
  message: string
): WorkspaceError => new WorkspaceError({ kind, message });

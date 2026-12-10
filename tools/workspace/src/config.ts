import { Effect, Schema } from "effect";

import type { WorkspaceError } from "./errors.ts";
import { workspaceError } from "./errors.ts";

// The old library read these five names from its own environment. `DATA_DIR`
// defaults to /data in the entrypoints, and a token variable that is present
// but empty means "no token" there (`[ -n ... ]`), so empty normalises to
// absent here.
export const DEFAULT_DATA_DIR = "/data";

const RawEnvironment = Schema.Struct({
  DATA_DIR: Schema.optional(Schema.String),
  GITHUB_TOKEN: Schema.optional(Schema.String),
  GITHUB_TOKEN_FILE: Schema.optional(Schema.String),
  GITHUB_WRITER_TOKEN_FILE: Schema.optional(Schema.String),
  WORKSPACE_REPOS: Schema.optional(Schema.String),
});

export interface WorkspaceSettings {
  readonly dataDir: string;
  readonly repos: readonly string[];
  readonly token: string | undefined;
  readonly tokenFile: string | undefined;
  readonly writerTokenFile: string | undefined;
}

const present = (value: string | undefined): string | undefined =>
  value === undefined || value.length === 0 ? undefined : value;

// WORKSPACE_REPOS is a whitespace-separated list in the shell, and the shell
// word-splits it, so repeated whitespace and a leading or trailing separator
// produce no empty repo.
const splitRepos = (value: string | undefined): readonly string[] =>
  value === undefined
    ? []
    : value.split(/\s+/u).filter((part) => part.length > 0);

export const decodeSettings = (
  environment: Readonly<Record<string, string | undefined>>
): Effect.Effect<WorkspaceSettings, WorkspaceError> =>
  Schema.decodeEffect(RawEnvironment)(environment).pipe(
    Effect.mapError(() =>
      workspaceError("decode", "the workspace environment is invalid")
    ),
    Effect.map((raw) => ({
      dataDir: present(raw.DATA_DIR) ?? DEFAULT_DATA_DIR,
      repos: splitRepos(raw.WORKSPACE_REPOS),
      token: present(raw.GITHUB_TOKEN),
      tokenFile: present(raw.GITHUB_TOKEN_FILE),
      writerTokenFile: present(raw.GITHUB_WRITER_TOKEN_FILE),
    }))
  );

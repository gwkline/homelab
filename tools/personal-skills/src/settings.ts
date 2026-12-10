/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its decoded type under one name; the redeclaration is the API, not a typo. */
import { Effect, Schema } from "effect";

import type { PersonalSkillsError } from "./errors.ts";
import { personalSkillsError } from "./errors.ts";

// The harnesses the ADR-007 adapter table names. A literal, not a free
// string: an unknown adapter would otherwise be passed to the target-path
// switch and silently install nothing.
export const Adapter = Schema.Literals([
  "claude",
  "opencode",
  "hermes",
  "cursor",
  "codex",
]);
export type Adapter = typeof Adapter.Type;

export const Mode = Schema.Literals(["local", "git"]);
export type Mode = typeof Mode.Type;

export interface Settings {
  readonly adapters: string;
  readonly allowFloatingRef: boolean;
  readonly allowlist: string;
  readonly dirs: Readonly<Record<Adapter, string>>;
  readonly githubToken: string;
  readonly githubTokenFile: string;
  readonly hermesHome: string;
  readonly home: string;
  readonly ref: string;
  readonly source: string;
  readonly stateDir: string;
  readonly strict: boolean;
}

const defaults = {
  adapters: "claude hermes",
  hermesHome: "/data/hermes",
  source: "https://github.com/gwkline/.agent-skills",
} as const;

const Env = Schema.Struct({
  GITHUB_TOKEN: Schema.String,
  GITHUB_TOKEN_FILE: Schema.String,
  HERMES_HOME: Schema.String,
  HOME: Schema.String,
  SKILLS_ADAPTERS: Schema.String,
  SKILLS_ALLOWLIST: Schema.String,
  SKILLS_ALLOW_FLOATING_REF: Schema.String,
  SKILLS_DIR_CLAUDE: Schema.String,
  SKILLS_DIR_CODEX: Schema.String,
  SKILLS_DIR_CURSOR: Schema.String,
  SKILLS_DIR_HERMES: Schema.String,
  SKILLS_DIR_OPENCODE: Schema.String,
  SKILLS_REF: Schema.String,
  SKILLS_SOURCE: Schema.String,
  SKILLS_STATE_DIR: Schema.String,
  SKILLS_STRICT: Schema.String,
});

type EnvRecord = typeof Env.Type;

const valueOr = (value: string | undefined, fallback: string): string =>
  value === undefined || value === "" ? fallback : value;

const normalize = (
  env: Readonly<Record<string, string | undefined>>
): EnvRecord => ({
  GITHUB_TOKEN: env.GITHUB_TOKEN ?? "",
  GITHUB_TOKEN_FILE: env.GITHUB_TOKEN_FILE ?? "",
  HERMES_HOME: valueOr(env.HERMES_HOME, defaults.hermesHome),
  HOME: env.HOME ?? "",
  SKILLS_ADAPTERS: valueOr(env.SKILLS_ADAPTERS, defaults.adapters),
  SKILLS_ALLOWLIST: env.SKILLS_ALLOWLIST ?? "",
  SKILLS_ALLOW_FLOATING_REF: env.SKILLS_ALLOW_FLOATING_REF ?? "0",
  SKILLS_DIR_CLAUDE: env.SKILLS_DIR_CLAUDE ?? "",
  SKILLS_DIR_CODEX: env.SKILLS_DIR_CODEX ?? "",
  SKILLS_DIR_CURSOR: env.SKILLS_DIR_CURSOR ?? "",
  SKILLS_DIR_HERMES: env.SKILLS_DIR_HERMES ?? "",
  SKILLS_DIR_OPENCODE: env.SKILLS_DIR_OPENCODE ?? "",
  SKILLS_REF: env.SKILLS_REF ?? "",
  SKILLS_SOURCE: valueOr(env.SKILLS_SOURCE, defaults.source),
  SKILLS_STATE_DIR: env.SKILLS_STATE_DIR ?? "",
  SKILLS_STRICT: env.SKILLS_STRICT ?? "0",
});

const decodeEnv = Schema.decodeUnknownEffect(Env);

// The config file has no extension: the state directory is the contract,
// and the shell tool's default lives under HOME.
const stateDir = (decoded: EnvRecord): string =>
  decoded.SKILLS_STATE_DIR === ""
    ? `${decoded.HOME}/.agent-skills`
    : decoded.SKILLS_STATE_DIR;

export const decodeSettings = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<Settings, PersonalSkillsError> =>
  decodeEnv(normalize(env)).pipe(
    Effect.mapError(() =>
      personalSkillsError(
        "decode",
        "the personal-skills environment is invalid"
      )
    ),
    Effect.map((decoded) => ({
      adapters: decoded.SKILLS_ADAPTERS,
      allowFloatingRef: decoded.SKILLS_ALLOW_FLOATING_REF === "1",
      allowlist: decoded.SKILLS_ALLOWLIST,
      dirs: {
        claude: decoded.SKILLS_DIR_CLAUDE,
        codex: decoded.SKILLS_DIR_CODEX,
        cursor: decoded.SKILLS_DIR_CURSOR,
        hermes: decoded.SKILLS_DIR_HERMES,
        opencode: decoded.SKILLS_DIR_OPENCODE,
      },
      githubToken: decoded.GITHUB_TOKEN,
      githubTokenFile: decoded.GITHUB_TOKEN_FILE,
      hermesHome: decoded.HERMES_HOME,
      home: decoded.HOME,
      ref: decoded.SKILLS_REF,
      source: decoded.SKILLS_SOURCE,
      stateDir: stateDir(decoded),
      strict: decoded.SKILLS_STRICT === "1",
    }))
  );

import { Effect, Schema } from "effect";

import type { SkillsError } from "./errors.ts";
import { skillsError } from "./errors.ts";

// The environment is the only boundary that can stop the sync before it has
// touched the store. Every value here is a string because the pod hands over
// ConfigMap and Secret mounts as strings; the typed settings below are built
// after validation, never by coercing a bad value into a plausible one.
export interface SkillsSettings {
  readonly allowlist: string;
  readonly githubToken: string;
  readonly githubTokenFile: string;
  readonly ghToken: string;
  readonly linkDirs: readonly string[];
  readonly publicDir: string;
  readonly ref: string;
  readonly repoUrl: string;
  readonly secretScan: boolean;
  readonly srcPrefix: string;
  readonly statusFile: string;
  readonly target: string;
  readonly workdir: string;
}

const defaults = {
  repoUrl: "https://github.com/gwkline/.dotfiles",
  srcPrefix: "skills",
  workdir: "/tmp/skills-sync-repo",
} as const;

const Env = Schema.Struct({
  GH_TOKEN: Schema.String,
  GITHUB_TOKEN: Schema.String,
  GITHUB_TOKEN_FILE: Schema.String,
  SKILLS_ALLOWLIST: Schema.String,
  SKILLS_LINK_DIRS: Schema.String,
  SKILLS_PUBLIC_DIR: Schema.String,
  SKILLS_REF: Schema.String,
  SKILLS_REPO_URL: Schema.String,
  SKILLS_SECRET_SCAN: Schema.String,
  SKILLS_SRC_PREFIX: Schema.String,
  SKILLS_STATUS_FILE: Schema.String,
  SKILLS_TARGET: Schema.String,
  SKILLS_WORKDIR: Schema.String,
});

type EnvRecord = typeof Env.Type;

const valueOr = (value: string | undefined, fallback: string): string =>
  value === undefined || value === "" ? fallback : value;

const normalize = (
  env: Readonly<Record<string, string | undefined>>
): EnvRecord => ({
  GH_TOKEN: env.GH_TOKEN ?? "",
  GITHUB_TOKEN: env.GITHUB_TOKEN ?? "",
  GITHUB_TOKEN_FILE: env.GITHUB_TOKEN_FILE ?? "",
  SKILLS_ALLOWLIST: env.SKILLS_ALLOWLIST ?? "",
  SKILLS_LINK_DIRS: env.SKILLS_LINK_DIRS ?? "",
  SKILLS_PUBLIC_DIR: env.SKILLS_PUBLIC_DIR ?? "",
  SKILLS_REF: env.SKILLS_REF ?? "",
  SKILLS_REPO_URL: valueOr(env.SKILLS_REPO_URL, defaults.repoUrl),
  SKILLS_SECRET_SCAN: env.SKILLS_SECRET_SCAN ?? "",
  SKILLS_SRC_PREFIX: valueOr(env.SKILLS_SRC_PREFIX, defaults.srcPrefix),
  SKILLS_STATUS_FILE: env.SKILLS_STATUS_FILE ?? "",
  SKILLS_TARGET: env.SKILLS_TARGET ?? "",
  SKILLS_WORKDIR: valueOr(env.SKILLS_WORKDIR, defaults.workdir),
});

// A ref is a SHA, tag or branch; whitespace never belongs to one. The rest
// of the check keeps a line-injection or path-shaped ref out of git argv.
const stripWhitespace = (value: string): string => value.replaceAll(/\s/gu, "");
const REF = /^[A-Za-z0-9._-]+$/u;

const splitLinkDirs = (value: string): readonly string[] =>
  value.split(":").filter((entry) => entry !== "");

const toSettings = (
  decoded: EnvRecord
):
  | { readonly _tag: "ok"; readonly settings: SkillsSettings }
  | { readonly _tag: "error"; readonly message: string } => {
  if (decoded.SKILLS_TARGET === "" || decoded.SKILLS_REF === "") {
    return {
      _tag: "error",
      message: "SKILLS_TARGET and SKILLS_REF are required",
    };
  }
  const ref = stripWhitespace(decoded.SKILLS_REF);
  if (ref === "") {
    return { _tag: "error", message: "SKILLS_REF is empty" };
  }
  if (!REF.test(ref)) {
    return { _tag: "error", message: "SKILLS_REF has unsafe characters" };
  }
  if (/^https?:\/\/[^/?#]*@/iu.test(decoded.SKILLS_REPO_URL)) {
    return {
      _tag: "error",
      message: "SKILLS_REPO_URL must not contain HTTP credentials",
    };
  }
  return {
    _tag: "ok",
    settings: {
      allowlist: decoded.SKILLS_ALLOWLIST,
      ghToken: decoded.GH_TOKEN,
      githubToken: decoded.GITHUB_TOKEN,
      githubTokenFile: decoded.GITHUB_TOKEN_FILE,
      linkDirs: splitLinkDirs(decoded.SKILLS_LINK_DIRS),
      publicDir: decoded.SKILLS_PUBLIC_DIR,
      ref,
      repoUrl: decoded.SKILLS_REPO_URL,
      secretScan: decoded.SKILLS_SECRET_SCAN !== "0",
      srcPrefix: decoded.SKILLS_SRC_PREFIX,
      statusFile: decoded.SKILLS_STATUS_FILE,
      target: decoded.SKILLS_TARGET,
      workdir: decoded.SKILLS_WORKDIR,
    },
  };
};

const decodeEnv = Schema.decodeUnknownEffect(Env);

export const decodeSettings = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<SkillsSettings, SkillsError> =>
  decodeEnv(normalize(env)).pipe(
    Effect.mapError(() =>
      skillsError("decode", "the skills-sync environment is invalid")
    ),
    Effect.flatMap((decoded) => {
      const result = toSettings(decoded);
      return result._tag === "ok"
        ? Effect.succeed(result.settings)
        : Effect.fail(skillsError("config", result.message));
    })
  );

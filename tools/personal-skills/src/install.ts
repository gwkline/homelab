import type { Process } from "@homelab/process/process";
import { Effect, FileSystem, Option, Path, Schema } from "effect";

import type { AdapterResult } from "./adapters.ts";
import { installAdapter } from "./adapters.ts";
import { posixChecksum } from "./checksum.ts";
import type { PersonalSkillsError } from "./errors.ts";
import { personalSkillsError } from "./errors.ts";
import { isDirectory, isFile, relativeFiles } from "./fs-utils.ts";
import {
  fetchPinned,
  needsToken,
  resolveLocalCommit,
  resolveToken,
} from "./git.ts";
import type { ManifestEntry } from "./manifest.ts";
import { manifestEntries } from "./manifest.ts";
import { secretHits } from "./secret-scan.ts";
import { Adapter, decodeSettings } from "./settings.ts";
import type { Mode, Settings } from "./settings.ts";
import { writeStatus } from "./status.ts";
import { nowIso } from "./time.ts";

export interface InstallOutcome {
  readonly commit: string;
  readonly errors: readonly string[];
  readonly installed: readonly string[];
  readonly mode: Mode;
  readonly notes: readonly string[];
  readonly ok: boolean;
  readonly ref: string;
  readonly rejected: readonly string[];
  readonly skipped: readonly string[];
  readonly statusFile: string | null;
  readonly statusWritten: boolean;
  readonly strict: boolean;
  readonly warnings: readonly string[];
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/u;

type AdapterList =
  | { readonly _tag: "ok"; readonly adapters: readonly Adapter[] }
  | { readonly _tag: "unknown"; readonly name: string };

const adaptersOf = (raw: string): AdapterList => {
  const adapters: Adapter[] = [];
  for (const name of raw.split(/\s+/u).filter((part) => part !== "")) {
    const adapter = Schema.decodeUnknownOption(Adapter)(name);
    if (Option.isNone(adapter)) {
      return { _tag: "unknown", name };
    }
    adapters.push(adapter.value);
  }
  return { _tag: "ok", adapters };
};

interface Gate {
  readonly errors: readonly string[];
}

// ADR-007 D8: SKILL.md present, content clean, and every file reviewed.
// Content refusals are collected for status.json, not thrown.
const gateSkill = (
  name: string,
  dir: string,
  files: readonly string[]
): Effect.Effect<
  Gate,
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* install1() {
    const path = yield* Path.Path;
    if (!(yield* isFile(path.join(dir, "SKILL.md")))) {
      return { errors: [`skill ${name}: missing SKILL.md`] };
    }
    const hits = yield* secretHits(dir);
    if (hits.length > 0) {
      return {
        errors: [
          `skill ${name}: secret-pattern scan hit — skills never carry credential values`,
        ],
      };
    }
    const allowed = new Set(["SKILL.md", ...files]);
    const errors: string[] = [];
    for (const file of yield* relativeFiles(dir)) {
      if (!allowed.has(file)) {
        errors.push(
          `skill ${name}: unreviewed file '${file}' — list it under files: in skills.yaml after human review`
        );
      }
    }
    return { errors };
  });

interface Resolved {
  readonly commit: string;
  readonly early: boolean;
  readonly mode: Mode;
  readonly ref: string;
  readonly sourceDir: string;
}

const resolveSource = (
  settings: Settings,
  work: string,
  errors: string[],
  warnings: string[]
): Effect.Effect<
  Resolved,
  PersonalSkillsError,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* install2() {
    const path = yield* Path.Path;
    if (yield* isDirectory(settings.source)) {
      let commit = "unknown";
      if (yield* isDirectory(path.join(settings.source, ".git"))) {
        commit = yield* resolveLocalCommit(settings.source);
      }
      return {
        commit,
        early: false,
        mode: "local",
        ref: "local",
        sourceDir: settings.source,
      };
    }

    const base = {
      commit: "unknown",
      mode: "git" as const,
      ref: settings.ref,
      sourceDir: work,
    };
    if (settings.ref === "") {
      errors.push(
        "SKILLS_REF is required for git sources — pin a tag or full commit SHA for reproducibility"
      );
      return { ...base, early: true };
    }
    if (
      (settings.ref === "main" || settings.ref === "master") &&
      !settings.allowFloatingRef
    ) {
      errors.push(
        `SKILLS_REF=${settings.ref} is a floating ref — pin a tag or full SHA (override with SKILLS_ALLOW_FLOATING_REF=1)`
      );
      return { ...base, early: true };
    }
    if (/\s/u.test(settings.ref)) {
      errors.push("SKILLS_REF has whitespace — pins never contain one");
      return { ...base, early: true };
    }

    const token = yield* resolveToken(settings);
    if (needsToken(settings.source) && Option.isNone(token)) {
      warnings.push(
        "no token via GITHUB_TOKEN_FILE/GITHUB_TOKEN — private repos will fail to clone"
      );
    }
    const cloned = yield* fetchPinned(settings, token, work);
    if (cloned._tag === "error") {
      errors.push(cloned.message);
      return { ...base, early: true };
    }
    return { ...base, commit: cloned.commit, early: false };
  });

const validateManifest = (
  entries: readonly ManifestEntry[],
  sourceDir: string
): Effect.Effect<
  readonly string[],
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* install3() {
    const path = yield* Path.Path;
    const errors: string[] = [];
    for (const entry of entries) {
      if (!NAME.test(entry.name)) {
        errors.push(
          `manifest: invalid skill name '${entry.name}' (lowercase alnum/dash, <=64 chars)`
        );
      }
      if (!(yield* isDirectory(path.join(sourceDir, "skills", entry.name)))) {
        errors.push(
          `manifest: skill ${entry.name} has no skills/${entry.name} directory`
        );
      }
    }
    return errors;
  });

export const runFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<
  InstallOutcome,
  PersonalSkillsError,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* install4() {
    const settings = yield* decodeSettings(env);
    return yield* Effect.scoped(
      Effect.gen(function* install5() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs
          .makeTempDirectoryScoped({ prefix: "personal-skills-" })
          .pipe(
            Effect.mapError(() =>
              personalSkillsError(
                "io",
                "cannot create the installer work directory"
              )
            )
          );

        const errors: string[] = [];
        const warnings: string[] = [];
        const notes: string[] = [];
        const installed: string[] = [];
        const skipped: string[] = [];
        const rejected: string[] = [];

        const work = path.join(temp, "repo");
        const resolved = yield* resolveSource(settings, work, errors, warnings);

        const write = (): Effect.Effect<
          InstallOutcome,
          never,
          FileSystem.FileSystem | Path.Path
        > =>
          Effect.gen(function* install6() {
            const time = yield* nowIso;
            const ref = resolved.ref === "" ? "local" : resolved.ref;
            const result = yield* writeStatus(settings, {
              adapters: settings.adapters,
              commit: resolved.commit,
              errors,
              installed,
              mode: resolved.mode,
              ok: errors.length === 0,
              ref,
              rejected,
              skipped,
              source: settings.source,
              time,
            });
            if (result.warning !== null) {
              warnings.push(result.warning);
            }
            return {
              commit: resolved.commit,
              errors,
              installed,
              mode: resolved.mode,
              notes,
              ok: errors.length === 0,
              ref,
              rejected,
              skipped,
              statusFile: result.file,
              statusWritten: result.warning === null,
              strict: settings.strict,
              warnings,
            };
          });

        if (resolved.early) {
          return yield* write();
        }

        if (!(yield* isFile(path.join(resolved.sourceDir, "skills.yaml")))) {
          errors.push("skills.yaml missing at the source root");
          return yield* write();
        }
        const entries = yield* manifestEntries(resolved.sourceDir).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              errors.push(error.message);
              return [] as readonly ManifestEntry[];
            })
          )
        );
        errors.push(
          ...(yield* validateManifest(entries, resolved.sourceDir).pipe(
            Effect.catch((error) =>
              Effect.succeed([error.message] as readonly string[])
            )
          ))
        );

        const adapters = adaptersOf(settings.adapters);
        if (adapters._tag === "unknown") {
          errors.push(
            `unknown adapter '${adapters.name}' (supported: claude opencode hermes cursor codex)`
          );
          return yield* write();
        }

        const allowlist = settings.allowlist
          .split(/\s+/u)
          .filter((part) => part !== "");
        if (allowlist.length === 0) {
          notes.push(
            "SKILLS_ALLOWLIST is empty — default-deny, nothing will be installed"
          );
        }
        for (const name of allowlist) {
          if (!NAME.test(name)) {
            errors.push(`allowlist entry '${name}' is not a valid skill name`);
            continue;
          }
          const entry = entries.find((candidate) => candidate.name === name);
          if (entry === undefined) {
            errors.push(
              `allowlist entry '${name}' is not in the source manifest`
            );
            continue;
          }
          if (entry.allow !== "allow") {
            notes.push(`skill ${name}: not reviewed (allow: false) — skipped`);
            rejected.push(`${name} (not reviewed)`);
            continue;
          }
          const skillDir = path.join(resolved.sourceDir, "skills", name);
          const gate = yield* gateSkill(name, skillDir, entry.files).pipe(
            Effect.catch((error) => Effect.succeed({ errors: [error.message] }))
          );
          if (gate.errors.length > 0) {
            errors.push(...gate.errors);
            rejected.push(`${name} (failed review gates)`);
            continue;
          }
          const skillMd = path.join(skillDir, "SKILL.md");
          const bytes = yield* fs
            .readFile(skillMd)
            .pipe(
              Effect.mapError(() =>
                personalSkillsError("io", `cannot read ${skillMd}`)
              )
            );
          const sum = posixChecksum(bytes);
          for (const adapter of adapters.adapters) {
            const result: AdapterResult = yield* installAdapter(settings, {
              adapter,
              commit: resolved.commit,
              name,
              ref: resolved.ref,
              skillDir,
              skillMd,
              sum,
            });
            if (result._tag === "installed") {
              installed.push(result.label);
            } else if (result._tag === "skipped") {
              skipped.push(result.label);
              warnings.push(result.warning);
            } else if (result._tag === "error") {
              errors.push(result.message);
            }
          }
        }
        return yield* write();
      })
    );
  });

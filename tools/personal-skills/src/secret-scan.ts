import { Effect, FileSystem } from "effect";
import type { Path } from "effect";

import type { PersonalSkillsError } from "./errors.ts";
import { personalSkillsError } from "./errors.ts";
import { walkFiles } from "./fs-utils.ts";

// Fetched skills are scanned at install time, where gitleaks may not be
// installed. The set is the one the shell installer and tools/skills/src/secret-scan.ts
// already use, so a payload cannot slip between the paths.
const SECRET_PATTERN =
  "(github_pat_[A-Za-z0-9_]{20,}|gh[oprsu]_[A-Za-z0-9]{20,}|xox[bp]-|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY|tskey-[a-z]+-[A-Za-z0-9_-]{10,}|ops_eyJ[A-Za-z0-9+/]{100,}|sk-or-v1-[0-9a-f]{64}|sk-ant-[a-z]+[0-9]{2}-[A-Za-z0-9_-]{80,})";

const pattern = new RegExp(SECRET_PATTERN, "u");
const decoder = new TextDecoder("utf-8");

const isBinary = (bytes: Uint8Array): boolean => bytes.includes(0);

const candidate = (
  path: string
): Effect.Effect<string | null, PersonalSkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* secretScan1() {
    const fs = yield* FileSystem.FileSystem;
    const bytes = yield* fs
      .readFile(path)
      .pipe(
        Effect.mapError(() => personalSkillsError("io", `cannot read ${path}`))
      );
    return isBinary(bytes) ? null : decoder.decode(bytes);
  });

// `grep -I` skipped binary files, so an image with a matching byte sequence
// is not a credential. Only text that decodes is scanned.
export const secretHits = (
  root: string
): Effect.Effect<
  readonly string[],
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* secretScan2() {
    const files = yield* walkFiles(root);
    const hits: string[] = [];
    for (const file of files) {
      const text = yield* candidate(file);
      if (text !== null && pattern.test(text)) {
        hits.push(file);
      }
    }
    return hits;
  });

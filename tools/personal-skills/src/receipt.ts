import { Effect, FileSystem, Path } from "effect";
import type { Option } from "effect";

import type { PersonalSkillsError } from "./errors.ts";
import { personalSkillsError } from "./errors.ts";
import type { Adapter } from "./settings.ts";
import { nowIso } from "./time.ts";

export const receiptPath = (
  stateDir: string,
  adapter: Adapter,
  name: string,
  makePath: Path.Path
): string => makePath.join(stateDir, "receipts", adapter, name);

const readReceipt = (
  file: string
): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem> =>
  Effect.gen(function* receipt1() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(file).pipe(Effect.option);
  });

// The shell directory adapter recorded the source SKILL.md path, not a
// checksum. Such a receipt cannot establish which bytes it installed.
export const hasLegacyDirectoryReceipt = (
  file: string
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function* legacyReceipt() {
    const content = yield* readReceipt(file);
    return (
      content._tag === "Some" &&
      content.value
        .split("\n")
        .some((line) => line.startsWith("sum=") && line.endsWith("/SKILL.md"))
    );
  });

// The receipt is the installer's claim of ownership. A matching commit and
// content sum means the installed bytes are already what this pin asks for,
// so the adapter can no-op without touching the target.
export const receiptMatches = (
  file: string,
  commit: string,
  sum: string
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function* receipt2() {
    const content = yield* readReceipt(file);
    if (content._tag === "None") {
      return false;
    }
    const lines = content.value.split("\n");
    return lines.includes(`commit=${commit}`) && lines.includes(`sum=${sum}`);
  });

export interface Receipt {
  readonly adapter: Adapter;
  readonly commit: string;
  readonly name: string;
  readonly ref: string;
  readonly sum: string;
}

export const writeReceipt = (
  stateDir: string,
  receipt: Receipt
): Effect.Effect<
  void,
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* receipt3() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = receiptPath(stateDir, receipt.adapter, receipt.name, path);
    const time = yield* nowIso;
    const body = [
      `adapter=${receipt.adapter}`,
      `name=${receipt.name}`,
      `ref=${receipt.ref}`,
      `commit=${receipt.commit}`,
      `sum=${receipt.sum}`,
      `time=${time}`,
      "",
    ].join("\n");
    yield* fs
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(
        Effect.mapError(() =>
          personalSkillsError(
            "io",
            `cannot create receipt dir for ${receipt.adapter}/${receipt.name}`
          )
        )
      );
    yield* fs
      .writeFileString(file, body)
      .pipe(
        Effect.mapError(() =>
          personalSkillsError(
            "io",
            `cannot write receipt for ${receipt.adapter}/${receipt.name}`
          )
        )
      );
  });

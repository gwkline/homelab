import { Buffer } from "node:buffer";

import { Effect, FileSystem, Path } from "effect";

import { frontmatterField, stripFrontmatter } from "./frontmatter.ts";
import { copyTree, entryExists } from "./fs-utils.ts";
import {
  hasLegacyDirectoryReceipt,
  receiptMatches,
  receiptPath,
  writeReceipt,
} from "./receipt.ts";
import type { Adapter, Settings } from "./settings.ts";

export type AdapterResult =
  | { readonly _tag: "installed"; readonly label: string }
  | { readonly _tag: "noop" }
  | {
      readonly _tag: "skipped";
      readonly label: string;
      readonly warning: string;
    }
  | { readonly _tag: "error"; readonly message: string };

export interface AdapterInput {
  readonly adapter: Adapter;
  readonly commit: string;
  readonly name: string;
  readonly ref: string;
  readonly skillDir: string;
  readonly skillMd: string;
  readonly sum: string;
}

const defaultDirs = (
  settings: Settings,
  makePath: Path.Path
): Readonly<Record<Adapter, string>> => ({
  claude: makePath.join(settings.home, ".claude", "skills"),
  codex: makePath.join(settings.home, ".codex"),
  cursor: makePath.join(settings.home, ".cursor", "rules"),
  hermes: makePath.join(settings.hermesHome, "skills"),
  opencode: makePath.join(settings.home, ".config", "opencode", "skill"),
});

export const adapterDir = (
  settings: Settings,
  adapter: Adapter,
  makePath: Path.Path
): string => {
  const override = settings.dirs[adapter];
  return override === "" ? defaultDirs(settings, makePath)[adapter] : override;
};

const unowned = (
  adapter: Adapter,
  name: string,
  target: string
): AdapterResult => ({
  _tag: "skipped",
  label: `${adapter}/${name} (unowned target)`,
  warning: `adapter ${adapter}: ${target} exists but was not installed by us — leaving user state untouched`,
});

const failure = (
  adapter: Adapter,
  error: { readonly message: string }
): AdapterResult => ({
  _tag: "error",
  message: `adapter ${adapter}: ${error.message}`,
});

const copyAdapter = (
  settings: Settings,
  input: AdapterInput
): Effect.Effect<AdapterResult, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* adapters1() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = adapterDir(settings, input.adapter, path);
    const target = path.join(dir, input.name);
    const receipt = receiptPath(
      settings.stateDir,
      input.adapter,
      input.name,
      path
    );
    const targetExists = yield* entryExists(target);
    const receiptExists = yield* entryExists(receipt);
    if (targetExists && !receiptExists) {
      return unowned(input.adapter, input.name, target);
    }
    if (targetExists && (yield* hasLegacyDirectoryReceipt(receipt))) {
      return {
        _tag: "skipped",
        label: `${input.adapter}/${input.name} (legacy receipt)`,
        warning: `adapter ${input.adapter}: ${target} has a legacy receipt without a checksum — leaving existing content untouched`,
      } satisfies AdapterResult;
    }
    if (
      receiptExists &&
      (yield* receiptMatches(receipt, input.commit, input.sum))
    ) {
      return { _tag: "noop" } satisfies AdapterResult;
    }
    yield* fs.remove(target, { force: true, recursive: true });
    yield* fs.makeDirectory(target, { recursive: true });
    yield* copyTree(input.skillDir, target);
    yield* writeReceipt(settings.stateDir, {
      adapter: input.adapter,
      commit: input.commit,
      name: input.name,
      ref: input.ref,
      sum: input.sum,
    });
    return {
      _tag: "installed",
      label: `${input.adapter}/${input.name}`,
    } satisfies AdapterResult;
  }).pipe(
    Effect.match({
      onFailure: (error) => failure(input.adapter, error),
      onSuccess: (value) => value,
    })
  );

// Cursor wants an always-on rule file, not a skill directory. The file name
// is installer-owned so a user rule for the same skill is never touched.
const cursorAdapter = (
  settings: Settings,
  input: AdapterInput
): Effect.Effect<AdapterResult, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* adapters2() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = adapterDir(settings, "cursor", path);
    const target = path.join(dir, `agent-skills-${input.name}.mdc`);
    const receipt = receiptPath(settings.stateDir, "cursor", input.name, path);
    const targetExists = yield* entryExists(target);
    const receiptExists = yield* entryExists(receipt);
    if (targetExists && !receiptExists) {
      return unowned("cursor", input.name, target);
    }
    if (
      receiptExists &&
      (yield* receiptMatches(receipt, input.commit, input.sum))
    ) {
      return { _tag: "noop" } satisfies AdapterResult;
    }
    const text = yield* fs.readFileString(input.skillMd);
    const description = frontmatterField(text, "description");
    const rendered = `---\ndescription: ${description}\nalwaysApply: true\n---\n\n${stripFrontmatter(text)}`;
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(target, rendered);
    yield* writeReceipt(settings.stateDir, {
      adapter: "cursor",
      commit: input.commit,
      name: input.name,
      ref: input.ref,
      sum: input.sum,
    });
    return {
      _tag: "installed",
      label: `cursor/${input.name}`,
    } satisfies AdapterResult;
  }).pipe(
    Effect.match({
      onFailure: (error) => failure("cursor", error),
      onSuccess: (value) => value,
    })
  );

const removeBlock = (text: string, begin: string, end: string): string => {
  const kept: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (line.includes(begin)) {
      inside = true;
      continue;
    }
    if (inside && line.includes(end)) {
      inside = false;
      continue;
    }
    if (!inside) {
      kept.push(line);
    }
  }
  return kept.join("\n");
};

// Codex reads one shared AGENTS.md, so the installer writes only inside a
// marker-guarded block and a refresh rewrites just that block.
const codexAdapter = (
  settings: Settings,
  input: AdapterInput
): Effect.Effect<AdapterResult, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* adapters3() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = adapterDir(settings, "codex", path);
    const target = path.join(dir, "AGENTS.md");
    const receipt = receiptPath(settings.stateDir, "codex", input.name, path);
    const begin = `agent-skills:${input.name}:begin`;
    const end = `agent-skills:${input.name}:end`;
    const targetExists = yield* entryExists(target);
    // Search ASCII markers through a lossless byte-to-string mapping.
    const current = targetExists
      ? Buffer.from(yield* fs.readFile(target)).toString("latin1")
      : "";
    const present = current.includes(begin);
    if (
      present &&
      (yield* entryExists(receipt)) &&
      (yield* receiptMatches(receipt, input.commit, input.sum))
    ) {
      return { _tag: "noop" } satisfies AdapterResult;
    }
    const text = yield* fs.readFileString(input.skillMd);
    const block = `\n<!-- ${begin} -->\n## Skill: ${input.name}\n\n${stripFrontmatter(text)}\n<!-- ${end} -->\n`;
    const base = present ? removeBlock(current, begin, end) : current;
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFile(
      target,
      Buffer.concat([Buffer.from(base, "latin1"), Buffer.from(block, "utf-8")])
    );
    yield* writeReceipt(settings.stateDir, {
      adapter: "codex",
      commit: input.commit,
      name: input.name,
      ref: input.ref,
      sum: input.sum,
    });
    return {
      _tag: "installed",
      label: `codex/${input.name}`,
    } satisfies AdapterResult;
  }).pipe(
    Effect.match({
      onFailure: (error) => failure("codex", error),
      onSuccess: (value) => value,
    })
  );

type Installer = (
  settings: Settings,
  input: AdapterInput
) => Effect.Effect<AdapterResult, never, FileSystem.FileSystem | Path.Path>;

const installers: Readonly<Record<Adapter, Installer>> = {
  claude: copyAdapter,
  codex: codexAdapter,
  cursor: cursorAdapter,
  hermes: copyAdapter,
  opencode: copyAdapter,
};

export const installAdapter = (
  settings: Settings,
  input: AdapterInput
): Effect.Effect<AdapterResult, never, FileSystem.FileSystem | Path.Path> =>
  installers[input.adapter](settings, input);

import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";

import { isMainModule, repoRootFrom, writeOutcome } from "../src/cli-entry.ts";

const entry = new URL("../src/cli-entry.ts", import.meta.url);

const withEntry = <A>(entryArgs: string[], check: () => A): A => {
  const { argv } = process;
  process.argv = [process.execPath, ...entryArgs];
  try {
    return check();
  } finally {
    process.argv = argv;
  }
};

it("writes exact lines to stdout before writing to stderr", () => {
  const writes: [string, unknown][] = [];
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk) => {
      writes.push(["stdout", chunk]);
      return true;
    });
  const stderr = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk) => {
      writes.push(["stderr", chunk]);
      return true;
    });
  try {
    const effect = writeOutcome({
      exitCode: 7,
      stderr: ["%s error", ""],
      stdout: ["first", "second\n"],
    });
    expect(writes).toEqual([]);
    Effect.runSync(writeOutcome({ exitCode: 0, stderr: [], stdout: [] }));
    expect(writes).toEqual([]);
    Effect.runSync(effect);
    expect(writes).toEqual([
      ["stdout", "first\n"],
      ["stdout", "second\n\n"],
      ["stderr", "%s error\n"],
      ["stderr", "\n"],
    ]);
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
});

it("resolves the repository root from a host-ops module URL", () => {
  expect(repoRootFrom(entry.href)).toBe(
    path.resolve(fileURLToPath(new URL("../../..", import.meta.url)))
  );
});

it("matches the entry module directly or through a symlink", () => {
  const entryPath = fileURLToPath(entry);
  const directory = mkdtempSync(path.join(tmpdir(), "host-ops-entry-"));
  try {
    const link = path.join(directory, "entry.ts");
    symlinkSync(entryPath, link);
    expect(withEntry([entryPath], () => isMainModule(entry.href))).toBe(true);
    expect(withEntry([link], () => isMainModule(entry.href))).toBe(true);
    expect(withEntry([entryPath], () => isMainModule(import.meta.url))).toBe(
      false
    );
    expect(
      withEntry([path.join(directory, "missing")], () =>
        isMainModule(entry.href)
      )
    ).toBe(false);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

it("does not match when the entry argument is absent or empty", () => {
  expect(withEntry([], () => isMainModule(entry.href))).toBe(false);
  expect(withEntry([""], () => isMainModule(entry.href))).toBe(false);
});

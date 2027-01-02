import { execFileSync } from "node:child_process";
// @effect-diagnostics asyncFunction:off -- local eval CLIs read private files
import { createHash } from "node:crypto";
import { open, readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

export const sha256Hex = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export const readUtf8 = (path: string): Promise<string> =>
  readFile(path, "utf-8");

export const writePrivate = async (
  path: string,
  contents: string
): Promise<void> => {
  await writeFile(path, contents, { encoding: "utf-8", mode: 0o600 });
};

export const appendPrivateSync = async (
  path: string,
  contents: string
): Promise<void> => {
  const handle = await open(path, "a", 0o600);
  try {
    await handle.write(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

export const writePrivateNew = async (
  path: string,
  contents: string
): Promise<void> => {
  await writeFile(path, contents, {
    encoding: "utf-8",
    flag: "wx",
    mode: 0o600,
  });
};

export const asRecord = (
  value: unknown,
  context: string
): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${context}: expected an object`);
  }
  return value as Record<string, unknown>;
};

export const parseJsonl = (text: string, path: string): unknown[] => {
  const rows: unknown[] = [];
  const lines = text.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined || line.trim() === "") {
      continue;
    }
    try {
      rows.push(JSON.parse(line) as unknown);
    } catch {
      throw new Error(`Invalid JSONL at ${path}:${i + 1}`);
    }
  }
  return rows;
};

export const gitHead = (cwd: string): string => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf-8",
    }).trim();
  } catch {
    throw new Error("Could not read the source commit; pass --source-commit");
  }
};

export const gitRoot = (cwd: string): string | null => {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf-8",
    }).trim();
  } catch {
    return null;
  }
};

export const isInside = (parent: string, child: string): boolean => {
  const relative = nodePath.relative(
    nodePath.resolve(parent),
    nodePath.resolve(child)
  );
  return (
    relative === "" ||
    (!relative.startsWith("..") && !nodePath.isAbsolute(relative))
  );
};

export const refuseRepoPath = (path: string, repoRoot: string | null): void => {
  if (repoRoot !== null && isInside(repoRoot, path)) {
    throw new Error(
      `${path} is inside the git checkout; write private eval artifacts outside the repo`
    );
  }
};

export const argValue = (
  args: readonly string[],
  name: string
): string | undefined => {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} needs a value`);
  }
  return value;
};

export const argFlag = (args: readonly string[], name: string): boolean =>
  args.includes(name);

export const requireArg = (args: readonly string[], name: string): string => {
  const value = argValue(args, name);
  if (value === undefined) {
    throw new Error(`missing ${name}`);
  }
  return value;
};

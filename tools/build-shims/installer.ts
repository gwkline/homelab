import { accessSync, constants, statSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

import { enabled, tools } from "../resource-guard/config.ts";
import type { Environment, Tool } from "../resource-guard/config.ts";
import { pathEntries } from "../resource-guard/linux.ts";

export const root = "/tmp/work-resource-guard";
export const defaultMap = path.join(root, "commands.json");

const findTool = (tool: Tool, env: Environment): string | undefined => {
  for (const directory of pathEntries(env)) {
    const candidate = directory
      ? `${directory.replace(/\/$/u, "")}/${tool}`
      : tool;
    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // Try the next PATH entry.
    }
  }
};

const entry = async (target: string) => {
  try {
    return await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }
};

const installLink = async (link: string, shim: string): Promise<void> => {
  const existing = await entry(link);
  if (existing?.isSymbolicLink()) {
    await unlink(link);
  } else if (existing) {
    throw new Error("unexpected file in generated guard directory");
  }
  await symlink(shim, link);
};

/* oxlint-disable no-bitwise -- The flags form a POSIX open bitmask. */
const mapFlags =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_NOFOLLOW;
/* oxlint-enable no-bitwise */

export const install = (directory: string, env: Environment, shim: string) =>
  Effect.tryPromise(async () => {
    const commands: Partial<Record<Tool, string>> = {};
    if (!enabled(env)) {
      return commands;
    }
    const bin = path.join(directory, "bin");
    const [dirEntry, binEntry] = await Promise.all([
      entry(directory),
      entry(bin),
    ]);
    if (dirEntry?.isSymbolicLink() || binEntry?.isSymbolicLink()) {
      throw new Error("guard directories must not be symlinks");
    }
    for (const tool of tools) {
      const candidate = findTool(tool, env);
      if (candidate) {
        commands[tool] = candidate;
      }
    }
    await mkdir(directory, { mode: 0o700, recursive: true });
    await mkdir(bin, { mode: 0o700, recursive: true });
    const temporary = path.join(directory, "commands.json.tmp");
    await writeFile(temporary, JSON.stringify(commands), {
      flag: mapFlags,
      mode: 0o600,
    });
    await chmod(temporary, 0o600);
    await rename(temporary, path.join(directory, "commands.json"));
    for (const tool of Object.keys(commands)) {
      // oxlint-disable-next-line no-await-in-loop -- Install shims in discovery order.
      await installLink(path.join(bin, tool), shim);
    }
    return commands;
  });

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { ftruncateSync, openSync, readSync, writeSync } from "node:fs";
import { readFile, readdir, statfs } from "node:fs/promises";
import { constants } from "node:os";
import paths from "node:path";

import { Effect, Schema } from "effect";

import { DEFAULT_PATH, LOCK_OWNER_ENV, log } from "./config.ts";
import type { Environment } from "./config.ts";

export { closeSync as closeLock } from "node:fs";

export type Argument = string | Buffer;
export type Command = readonly [Argument, ...Argument[]];
export type Signal = "SIGTERM" | "SIGINT";
export type Probe = (
  path: string
) => bigint | number | Promise<bigint | number>;
export const launcher = paths.resolve(import.meta.dirname, "launch");
const execArgv0 = "work-guard-exec";

const execArguments = ([name, ...args]: Command) => {
  const command = [name, ...args];
  if (command.every((arg) => typeof arg === "string")) {
    return { args: command, argv0: execArgv0 };
  }
  const encoded: string[] = [];
  for (const arg of command) {
    if (typeof arg === "string") {
      encoded.push("s", arg);
    } else {
      encoded.push("b");
      // Stay below Linux's per-argument size limit after hex encoding.
      for (let offset = 0; offset < arg.length; offset += 16_384) {
        encoded.push(arg.subarray(offset, offset + 16_384).toString("hex"));
      }
      encoded.push("");
    }
  }
  return { args: encoded, argv0: "work-guard-exec-bytes" };
};

export const availableBytes = async (
  path: string,
  stat: (path: string) => Promise<{ bavail: bigint; frsize: bigint }> = (
    target
  ) => statfs(target, { bigint: true })
): Promise<bigint> => {
  const { bavail, frsize } = await stat(path);
  if (bavail < 0n || frsize <= 0n) {
    throw new RangeError("invalid filesystem statistics");
  }
  return bavail * frsize;
};

export const shellStatus = (
  code: number | null,
  signal: NodeJS.Signals | null
): number => code ?? (signal ? 128 + constants.signals[signal] : 127);

export const execCommand = (
  command: Command,
  env: Environment
): Effect.Effect<number> =>
  Effect.sync(() => {
    const { argv0, args } = execArguments(command);
    process.execve?.(launcher, [argv0, ...args], env);
    log("command could not be started");
    return 127;
  });

export interface Child {
  readonly pid: number;
  readonly result: () => number | undefined;
  readonly finished: Promise<number>;
}

export const startChild = async (
  command: Command,
  env: Environment
): Promise<Child> => {
  const { argv0, args } = execArguments(command);
  const child = spawn(launcher, args, {
    argv0,
    detached: true,
    env,
    stdio: "inherit",
  });
  let result: number | undefined;
  const finished = Promise.withResolvers<number>();
  child.once("exit", (code, signal) => {
    result = shellStatus(code, signal);
    finished.resolve(result);
  });
  await once(child, "spawn");
  if (child.pid === undefined) {
    throw new Error("command pid unavailable");
  }
  return { finished: finished.promise, pid: child.pid, result: () => result };
};

interface ProcRow {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
}

const procRow = async (
  pid: number,
  proc: string
): Promise<ProcRow | undefined> => {
  try {
    const stat = await readFile(
      paths.resolve(proc, String(pid), "stat"),
      "utf-8"
    );
    const end = stat.lastIndexOf(")");
    if (end === -1) {
      return;
    }
    const [, parent, group] = stat
      .slice(end + 2)
      .trim()
      .split(/\s+/u);
    if (!parent || !group || !/^\d+$/u.test(parent) || !/^\d+$/u.test(group)) {
      return;
    }
    return { group: Number(group), parent: Number(parent), pid };
  } catch {
    // The process may exit before its row is read.
  }
};

export const parentPid = async (
  pid: number,
  proc = "/proc"
): Promise<number | undefined> => {
  const row = await procRow(pid, proc);
  return row?.parent;
};

export const descendantGroups = async (
  pid: number,
  proc = "/proc"
): Promise<Set<number>> => {
  const byParent = new Map<number, ProcRow[]>();
  try {
    const names = await readdir(proc);
    const entries = names.filter((entry) => /^\d+$/u.test(entry));
    for (const row of await Promise.all(
      entries.map((entry) => procRow(Number(entry), proc))
    )) {
      if (!row) {
        continue;
      }
      const siblings = byParent.get(row.parent);
      if (siblings) {
        siblings.push(row);
      } else {
        byParent.set(row.parent, [row]);
      }
    }
  } catch {
    log("descendant snapshot unavailable; managing primary process group only");
  }
  const groups = new Set([pid]);
  const seen = new Set([pid]);
  for (const parent of seen) {
    for (const child of byParent.get(parent) ?? []) {
      if (child.pid === child.group) {
        groups.add(child.group);
      }
      seen.add(child.pid);
    }
  }
  return groups;
};

export const sendSignal = (
  pid: number,
  signal: NodeJS.Signals | 0
): boolean => {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return false;
    }
    throw error;
  }
};

export const openLock = (path: string): number => openSync(path, "a+", 0o600);

export const flock = (fd: number, unlock = false): boolean => {
  const result = spawnSync(
    "/usr/bin/flock",
    unlock ? ["-u", "3"] : ["-n", "-E", "73", "3"],
    {
      stdio: ["ignore", "ignore", "ignore", fd],
    }
  );
  if (result.status === 0) {
    return true;
  }
  if (!unlock && result.status === 73) {
    return false;
  }
  throw new Error("build lock operation failed");
};

const lockOwner = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      pid: Schema.Int,
      token: Schema.String,
    })
  )
);

export const inheritedLock = async (
  env: Environment,
  fd: number,
  parent = process.ppid,
  lookup = parentPid
): Promise<boolean | undefined> => {
  const token = env[LOCK_OWNER_ENV];
  if (!token) {
    return false;
  }
  let owner: ReturnType<typeof lockOwner>;
  try {
    const data = Buffer.alloc(4096);
    owner = lockOwner(
      data.toString("utf-8", 0, readSync(fd, data, 0, data.length, 0))
    );
  } catch {
    return false;
  }
  if (owner.token !== token || owner.pid <= 1) {
    return false;
  }
  const seen = new Set<number>();
  let pid = parent;
  while (pid > 1 && !seen.has(pid)) {
    if (pid === owner.pid) {
      if (!flock(fd)) {
        return true;
      }
      flock(fd, true);
      return false;
    }
    seen.add(pid);
    // oxlint-disable-next-line no-await-in-loop -- Each lookup discovers the next PID.
    const next = await lookup(pid);
    if (next === undefined) {
      return;
    }
    pid = next;
  }
  return false;
};

export const writeOwner = (fd: number, token: string): void => {
  const data = Buffer.from(JSON.stringify({ pid: process.pid, token }));
  ftruncateSync(fd, 0);
  if (writeSync(fd, data, 0, data.length, 0) !== data.length) {
    throw new Error("incomplete lock metadata");
  }
};

export const pathEntries = (env: Environment): string[] =>
  (env.PATH ?? DEFAULT_PATH).split(":");

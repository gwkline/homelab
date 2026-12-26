import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import paths from "node:path";
import { setTimeout } from "node:timers/promises";

import { assert } from "vitest";

const runtime = process.env.WORK_GUARD_TEST_RUNTIME ?? "";
export const cliPath = paths.join(runtime, "work-resource-guard");
export const shimPath = paths.join(runtime, "launch");
export const node = process.execPath;
export const js = (code: string, ...args: string[]): [string, ...string[]] => [
  node,
  "-e",
  code,
  ...args,
];

const cleanEnvironment = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("WORK_") &&
        key !== "NODE_OPTIONS" &&
        key !== "CARGO_BUILD_JOBS"
    )
  );

export const alive = (pid: number): boolean => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    return !["Z", "X"].includes(stat.charAt(stat.lastIndexOf(")") + 2));
  } catch {
    return false;
  }
};

export const waitFor = async (predicate: () => boolean): Promise<void> => {
  const deadline = performance.now() + 4000;
  while (!predicate() && performance.now() < deadline) {
    await setTimeout(15);
  }
  assert.isTrue(predicate(), "child did not reach the expected state");
};

export const waitFile = (file: string) => waitFor(() => existsSync(file));
export const read = (file: string) => readFileSync(file, "utf-8");

const cliArgs = (command: readonly string[], mode = "build", tool = "npm") =>
  mode === "build"
    ? [mode, "--tool", tool, "--", ...command]
    : [mode, "--", ...command];

export const fixture = () => {
  const root = mkdtempSync(paths.join(tmpdir(), "work-guard-test-"));
  const path = (name: string) => paths.join(root, name);
  const env: NodeJS.ProcessEnv = {
    ...cleanEnvironment(),
    WORK_RESOURCE_GUARD: "1",
    WORK_RESOURCE_SCOPE: "work",
    WORK_GUARD_PATH: root,
    WORK_BUILD_LOCK: path("build.lock"),
    WORK_SERVER_START_GIB: "0.001",
    WORK_GUARD_START_GIB: "0.001",
    WORK_GUARD_STOP_GIB: "0.0005",
    WORK_GUARD_POLL_SECONDS: "0.03",
    WORK_GUARD_GRACE_SECONDS: "0.15",
  };
  const config = {
    path: root,
    lockPath: path("build.lock"),
    startBytes: 100,
    stopBytes: 80,
    pollSeconds: 0.03,
    graceSeconds: 0.15,
  };
  const children: ChildProcess[] = [];
  const pids: string[] = [];
  const launch = (
    file: string,
    args: readonly string[],
    envOverride = env,
    timeout?: number
  ) => {
    const child = spawn(file, args, {
      env: envOverride,
      stdio: ["ignore", "pipe", "pipe"],
      ...(timeout === undefined ? {} : { timeout }),
    });
    children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    const finished = new Promise<{
      status: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stdout, stderr }));
    });
    return { child, finished, logs: () => stderr };
  };
  const cli = (
    command: readonly string[],
    mode = "build",
    envOverride = env,
    tool = "npm"
  ) =>
    launch(cliPath, cliArgs(command, mode, tool), envOverride, 7000).finished;
  const start = (command: readonly string[], mode = "build") =>
    launch(cliPath, cliArgs(command, mode));
  const inject = (
    command: readonly string[],
    mode: string,
    ready = "",
    recovery = "",
    envOverride = env
  ) =>
    launch(
      node,
      [paths.join(runtime, "probe.mjs"), mode, ready, recovery, ...command],
      envOverride
    );
  const stubbornGroup = () => {
    const ready = path("ready.json");
    pids.push(ready);
    const command = js(
      `const child=require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"], {stdio:'ignore'});
       process.on('SIGTERM',()=>{});
       require('node:fs').writeFileSync(process.argv[1], JSON.stringify([process.pid, child.pid]));
       setInterval(()=>{},1000)`,
      ready
    );
    return { command, ready };
  };
  const cleanup = async () => {
    for (const child of children) {
      if (
        child.exitCode !== null ||
        child.signalCode !== null ||
        child.pid === undefined
      ) {
        continue;
      }
      child.kill("SIGTERM");
      try {
        await waitFor(
          () => child.exitCode !== null || child.signalCode !== null
        );
      } catch {
        child.kill("SIGKILL");
      }
    }
    for (const marker of pids) {
      if (!existsSync(marker)) {
        continue;
      }
      for (const pid of JSON.parse(read(marker)) as number[]) {
        if (alive(pid)) {
          process.kill(pid, "SIGKILL");
        }
      }
    }
    rmSync(root, { recursive: true, force: true });
  };
  return {
    root,
    path,
    env,
    config,
    cli,
    start,
    inject,
    stubbornGroup,
    cleanup,
  };
};

export const assertGroupDead = (ready: string) =>
  waitFor(() =>
    (JSON.parse(read(ready)) as number[]).every((pid) => !alive(pid))
  );

export const makeExecutable = (target: string, content: string): void => {
  writeFileSync(target, content, { mode: 0o700 });
};

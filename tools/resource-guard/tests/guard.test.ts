import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { assert } from "vitest";

import {
  buildEnvironment,
  configFromEnv,
  GIB,
  readonlyCommand,
  tools,
} from "../config.ts";
import { hasSpace, serializedBuild } from "../guard.ts";
import {
  availableBytes,
  closeLock,
  descendantGroups,
  inheritedLock,
  openLock,
  parentPid,
} from "../linux.ts";
import {
  alive,
  assertGroupDead,
  cliPath,
  fixture,
  js,
  makeExecutable,
  node,
  read,
  waitFile,
  waitFor,
} from "./test-fixtures.ts";

const withFixture =
  (run: (f: ReturnType<typeof fixture>) => void | Promise<void>) =>
  async () => {
    const f = fixture();
    try {
      await run(f);
    } finally {
      await f.cleanup();
    }
  };

const marker = (file: string) =>
  js("require('node:fs').writeFileSync(process.argv[1], '')", file);
const server = (file: string) =>
  js(
    "require('node:fs').writeFileSync(process.argv[1], '1'); setInterval(()=>{},1000)",
    file
  );
const nothing = js("");
const nested = (tool: string, cmd: string[]) => [
  cliPath,
  "build",
  "--tool",
  tool,
  "--",
  ...cmd,
];
const spawnNested = (cmd: string[]) =>
  js(
    "const [cmd,...args]=process.argv.slice(1); const r=require('node:child_process').spawnSync(cmd,args,{stdio:'inherit'}); process.exitCode=r.status??99",
    ...cmd
  );
const brokenProbe = () => {
  throw new Error("must not leak sensitive exception content");
};

it.effect("uses available not free blocks", () =>
  Effect.gen(function* availableBlocks() {
    const result = yield* Effect.promise(() =>
      availableBytes("unused", async () => ({
        bavail: 7n,
        bfree: 999n,
        frsize: 4096n,
      }))
    );
    assert.equal(result, 28_672n);
  })
);

it.effect("fails closed on stat errors and invalid stats", () =>
  Effect.gen(function* failedStats() {
    const f = fixture();
    try {
      assert.isFalse(yield* hasSpace(f.config, 100, brokenProbe));
      const invalid = yield* Effect.exit(
        Effect.tryPromise(() =>
          availableBytes("unused", async () => ({ bavail: -1n, frsize: 4096n }))
        )
      );
      assert.isTrue(Exit.isFailure(invalid));
      assert.equal(
        yield* serializedBuild(nothing, f.config, f.env, brokenProbe),
        75
      );
    } finally {
      yield* Effect.promise(f.cleanup);
    }
  })
);

it("keeps server and build thresholds independent", () => {
  const env = {
    WORK_SERVER_START_GIB: "22",
    WORK_GUARD_START_GIB: "25",
    WORK_GUARD_STOP_GIB: "20",
  };
  assert.equal(configFromEnv(env, "run").startBytes, 22 * GIB);
  assert.equal(configFromEnv(env, "build").startBytes, 25 * GIB);
  assert.equal(configFromEnv({}, "run").startBytes, 22 * GIB);
  const equal = { ...env, WORK_SERVER_START_GIB: "20" };
  assert.throws(() => configFromEnv(equal, "run"));
  assert.equal(configFromEnv(equal, "build").startBytes, 25 * GIB);
});

it(
  "keeps the interface alive below the build launch budget",
  withFixture(async (f) => {
    const ready = f.path("interface-ready");
    const built = f.path("build-started");
    const env = {
      ...f.env,
      WORK_SERVER_START_GIB: "22",
      WORK_GUARD_START_GIB: "25",
      WORK_GUARD_STOP_GIB: "20",
    };
    const { child, finished } = f.inject(server(ready), "run", "", "", env);
    await waitFile(ready);
    const result = await Effect.runPromise(
      serializedBuild(marker(built), configFromEnv(env), env, () =>
        Math.trunc(23.8 * GIB)
      )
    );
    assert.equal(result, 75);
    assert.isFalse(existsSync(built));
    assert.isNull(child.exitCode);
    child.kill("SIGTERM");
    assert.equal((await finished).status, 143);
  })
);

it("uses the historical defaults and rejects invalid configuration", () => {
  const config = configFromEnv({});
  assert.deepEqual(
    [config.startBytes, config.stopBytes, config.pollSeconds],
    [25 * GIB, 20 * GIB, 2]
  );
  for (const options of [
    { WORK_GUARD_POLL_SECONDS: "nan" },
    { WORK_GUARD_GRACE_SECONDS: "0" },
    { WORK_GUARD_START_GIB: "19" },
    { WORK_GUARD_STOP_GIB: "inf" },
  ]) {
    assert.throws(() => configFromEnv(options));
  }
});

it("keeps numeric env spelling and distinguishes bad watermarks", () => {
  const config = configFromEnv({ WORK_GUARD_START_GIB: " +2_6.5e0 " });
  assert.equal(config.startBytes, 26.5 * GIB);
  assert.throws(
    () => configFromEnv({ WORK_GUARD_START_GIB: "0x1a" }),
    RangeError,
    "invalid guard configuration"
  );
  assert.throws(
    () => configFromEnv({ WORK_GUARD_START_GIB: "1e300" }),
    RangeError,
    "invalid guard watermarks"
  );
});

it.concurrent(
  "preserves exact argv, environment and exit status",
  withFixture(async (f) => {
    const args = [
      "space word",
      "quote'\"",
      "$(must-not-run)",
      "",
      "--flag=value",
    ];
    const env = {
      ...f.env,
      CARGO_BUILD_JOBS: "7",
      NODE_OPTIONS: "--trace-warnings --max-old-space-size=1024",
    };
    const result = await f.cli(
      js(
        "console.log(JSON.stringify([process.argv.slice(1),process.env.CARGO_BUILD_JOBS,process.env.NODE_OPTIONS])); process.exitCode=23",
        ...args
      ),
      "build",
      env
    );
    assert.equal(result.status, 23, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [args, "7", env.NODE_OPTIONS]);
    assert.notInclude(result.stderr, "must-not-run");
  })
);

it(
  "passes a non-UTF-8 filename unchanged with and without supervision",
  withFixture((f) => {
    const file = Buffer.concat([Buffer.from(f.path("file-")), Buffer.of(255)]);
    writeFileSync(file, "raw filename");
    for (const enabled of ["0", "1"]) {
      const result = spawnSync(
        "/bin/sh",
        [
          "-c",
          'exec "$1" build --tool npm -- /bin/cat "$2$(printf \'\\377\')"',
          "raw-argv",
          cliPath,
          f.path("file-"),
        ],
        {
          env: { ...f.env, WORK_RESOURCE_GUARD: enabled },
          encoding: "utf-8",
          timeout: 7000,
        }
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "raw filename");
    }
  })
);

it("preserves NODE_OPTIONS and adds missing defaults", () => {
  for (const options of ["--trace-warnings", '--require="space name.js"']) {
    const result = buildEnvironment({ NODE_OPTIONS: options });
    assert.equal(result.NODE_OPTIONS, `${options} --max-old-space-size=3072`);
    assert.equal(result.CARGO_BUILD_JOBS, "2");
  }
  for (const options of [
    "--max_old_space_size 512",
    "--max-old-space-size=1024",
    '"bad',
  ]) {
    assert.equal(
      buildEnvironment({ NODE_OPTIONS: options }).NODE_OPTIONS,
      options
    );
  }
});

it.concurrent(
  "execs unmodified when disabled or out of scope",
  withFixture(async (f) => {
    const cmd = js(
      "console.log(JSON.stringify([process.env.CARGO_BUILD_JOBS,process.env.NODE_OPTIONS])); process.exitCode=19"
    );
    for (const setting of [
      { WORK_RESOURCE_GUARD: "0" },
      { WORK_RESOURCE_SCOPE: "personal" },
      { WORK_RESOURCE_SCOPE: "" },
    ]) {
      for (const mode of ["run", "build"]) {
        const result = await f.cli(cmd, mode, {
          ...f.env,
          ...setting,
          WORK_GUARD_PATH: "/does-not-exist",
        });
        assert.equal(result.status, 19, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), [null, null]);
      }
    }
  })
);

it.concurrent(
  "passes read-only queries even with invalid configuration",
  withFixture(async (f) => {
    const result = await f.cli([node, "--version"], "build", {
      ...f.env,
      WORK_GUARD_POLL_SECONDS: "not a number",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.notInclude(result.stderr, "work-resource-guard");
    for (const tool of tools) {
      assert.isTrue(readonlyCommand(tool, ["--version"]));
      assert.isFalse(readonlyCommand(tool, ["--version", "build"]));
      assert.isFalse(readonlyCommand(tool, ["run", "--version"]));
    }
  })
);

it("classifies Depot diagnostics conservatively", () => {
  const readOnly = [
    "ci diagnose --run run-id --output json",
    "ci logs job-id --timestamps -o json",
    "ci status run-id",
    "ci metrics run-id",
    "ci summary run-id",
    "ci artifacts list run-id",
    "list builds --project project-id",
    "ls projects",
    "list jobs",
    "ci diagnose --help",
    "build --help",
    "ci artifacts download --help",
  ];
  const heavy = [
    "build .",
    "bake",
    "pull build-id",
    "push build-id",
    "ci run",
    "ci rerun run-id",
    "ci retry job-id",
    "ci dispatch",
    "ci cancel job-id",
    "ci ssh job-id",
    "ci artifacts download artifact-id",
    "ci logs job-id --follow",
    "ci logs job-id -f",
    "ci logs job-id -of json",
    "ci logs job-id --output-file=logs.txt",
    "ci logs job-id --output-file logs.txt",
    "build --tag --help",
    "--org org-id ci diagnose",
    "ci unknown",
    "cache reset",
    "projects create",
  ];
  for (const args of readOnly) {
    assert.isTrue(readonlyCommand("depot", args.split(" ")), args);
  }
  for (const args of heavy) {
    assert.isFalse(readonlyCommand("depot", args.split(" ")), args);
  }
});

it.concurrent(
  "execs Depot diagnostics below the build budget without locking",
  withFixture(async (f) => {
    const depot = f.path("depot");
    makeExecutable(
      depot,
      `#!${node}\nconsole.log(JSON.stringify(process.argv.slice(2)))\n`
    );
    const env = {
      ...f.env,
      WORK_GUARD_START_GIB: "1000000",
      WORK_GUARD_POLL_SECONDS: "invalid",
    };
    const args = ["ci", "diagnose", "--run", "run-id", "--output", "json"];
    const result = await f.cli([depot, ...args], "build", env, "depot");
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), args);
    assert.equal(result.stderr, "");
    assert.isFalse(existsSync(f.config.lockPath));
    const heavy = await f.cli(
      [depot, "build", "."],
      "build",
      { ...env, WORK_GUARD_POLL_SECONDS: "0.03" },
      "depot"
    );
    assert.equal(heavy.status, 75);
    assert.equal(heavy.stdout, "");
    assert.include(heavy.stderr, "insufficient launch headroom");
  })
);

it.concurrent(
  "fails closed on invalid active config",
  withFixture(async (f) => {
    const result = await f.cli(js("console.log('should not run')"), "build", {
      ...f.env,
      WORK_GUARD_START_GIB: "bad",
    });
    assert.equal(result.status, 75);
    assert.equal(result.stdout, "");
  })
);

it.concurrent(
  "refuses low launch without deleting data",
  withFixture(async (f) => {
    const preserve = f.path("preserve-source");
    const launched = f.path("launched");
    const low = f.path("low");
    writeFileSync(preserve, "dirty source");
    writeFileSync(low, "");
    assert.equal(
      (await f.inject(marker(launched), "build", low).finished).status,
      75
    );
    assert.isFalse(existsSync(launched));
    assert.equal(read(preserve), "dirty source");
  })
);

it.concurrent(
  "fails closed on lock errors",
  withFixture(async (f) => {
    assert.equal(
      (
        await f.cli(nothing, "build", {
          ...f.env,
          WORK_BUILD_LOCK: f.path("absent/lock"),
        })
      ).status,
      75
    );
  })
);

it.concurrent(
  "serializes independent builds with flock",
  withFixture(async (f) => {
    const events = f.path("events");
    const release = f.path("release");
    const code = `const fs=require('node:fs');const [file,id,release]=process.argv.slice(1);
      fs.appendFileSync(file,'start:'+id+'\\n');
      const end=()=>fs.appendFileSync(file,'end:'+id+'\\n');
      if (!release) end();
      else {const poll=setInterval(()=>{if(fs.existsSync(release)){clearInterval(poll);end()}},5)}`;
    const first = f.start(js(code, events, "a", release));
    await waitFile(events);
    const second = f.start(js(code, events, "b"));
    await waitFor(() =>
      second.logs().includes("waiting for shared build slot")
    );
    assert.equal(read(events), "start:a\n");
    writeFileSync(release, "");
    const results = await Promise.all([first.finished, second.finished]);
    for (const result of results) {
      assert.equal(result.status, 0, result.stderr);
    }
    assert.equal(read(events), "start:a\nend:a\nstart:b\nend:b\n");
  })
);

it.concurrent(
  "reenters through a shell without an inherited lock descriptor",
  withFixture(async (f) => {
    const result = await f.cli([
      "/bin/sh",
      "-c",
      '"$@"; exit $?',
      "test",
      ...nested("cargo", js("console.log('nested'); process.exitCode=17")),
    ]);
    assert.equal(result.status, 17, result.stderr);
    assert.equal(result.stdout.trim(), "nested");
    assert.include(result.stderr, "shares ancestor");
  })
);

it.concurrent(
  "reenters through real Node spawn",
  withFixture(async (f) => {
    const result = await f.cli(
      spawnNested(nested("npm", js("console.log('node nested')")))
    );
    assert.equal(result.status, 0, result.stderr);
    assert.include(result.stdout, "node nested");
  })
);

it(
  "does not skip a lock with stale or forged ownership",
  withFixture(async (f) => {
    writeFileSync(
      f.config.lockPath,
      JSON.stringify({ pid: process.pid, token: "stale" })
    );
    const fd = openLock(f.config.lockPath);
    try {
      assert.isFalse(
        await inheritedLock({ WORK_BUILD_LOCK_OWNER: "other" }, fd, process.pid)
      );
      assert.isFalse(
        await inheritedLock({ WORK_BUILD_LOCK_OWNER: "stale" }, fd, process.pid)
      );
    } finally {
      closeLock(fd);
    }
  })
);

it(
  "refuses inaccessible ancestry rather than deadlocking",
  withFixture(async (f) => {
    writeFileSync(
      f.config.lockPath,
      JSON.stringify({ pid: 1_234_567, token: "owner" })
    );
    const env = { ...f.env, WORK_BUILD_LOCK_OWNER: "owner" };
    assert.equal(
      await Effect.runPromise(
        serializedBuild(
          [node, "-e", "throw Error('must not run')"],
          f.config,
          env,
          () => 100,
          (value, fd) =>
            inheritedLock(value, fd, 12_345, async (): Promise<undefined> => {})
        )
      ),
      75
    );
  })
);

it.concurrent(
  "kills the entire stubborn group on low space before releasing the slot",
  withFixture(async (f) => {
    const { command, ready } = f.stubbornGroup();
    assert.equal((await f.inject(command, "build", ready).finished).status, 75);
    await assertGroupDead(ready);
    assert.equal((await f.cli(nothing)).status, 0);
  })
);

it.concurrent(
  "stops the build when the stderr reader closes before low space",
  withFixture(async (f) => {
    const { command, ready } = f.stubbornGroup();
    const low = f.path("low");
    const { child, finished } = f.inject(command, "build", low);
    await waitFile(ready);
    child.stderr?.destroy();
    writeFileSync(low, "");
    assert.equal((await finished).status, 75);
    await assertGroupDead(ready);
    assert.equal((await f.cli(nothing)).status, 0);
  })
);

it.concurrent(
  "kills the group when a running build loses filesystem statistics",
  withFixture(async (f) => {
    const { command, ready } = f.stubbornGroup();
    assert.equal(
      (await f.inject(command, "build-error", ready).finished).status,
      75
    );
    await assertGroupDead(ready);
  })
);

it.concurrent(
  "kills a group on external TERM and returns 143",
  withFixture(async (f) => {
    const { command, ready } = f.stubbornGroup();
    const { child, finished } = f.start(command, "run");
    await waitFile(ready);
    child.kill("SIGTERM");
    assert.equal((await finished).status, 143);
    await assertGroupDead(ready);
  })
);

it.concurrent(
  "preserves a child's signal exit status",
  withFixture(async (f) => {
    assert.equal(
      (await f.cli(js("process.kill(process.pid,'SIGTERM')"))).status,
      143
    );
  })
);

it.concurrent(
  "waits for server launch headroom, then exits on pressure",
  withFixture(async (f) => {
    const launches = f.path("launches");
    const recovery = f.path("recovery");
    const child = f.inject(server(launches), "run", launches, recovery);
    await waitFor(() => child.logs().includes("waiting for launch headroom"));
    assert.isFalse(existsSync(launches));
    writeFileSync(recovery, "");
    await waitFile(launches);
    const result = await child.finished;
    assert.equal(result.status, 75, result.stderr);
    assert.equal(read(launches), "1");
  })
);

it.concurrent(
  "preserves coordinated state-saver shutdown",
  withFixture(async (f) => {
    const ready = f.path("leader-ready");
    const saverReady = f.path("saver-ready");
    const stop = f.path("stop-saver");
    const saved = f.path("saved-state");
    const interrupted = f.path("interrupted-saver");
    const saver = `const fs=require('node:fs'); const [ready,stop,saved,bad]=process.argv.slice(1);
    process.on('SIGTERM',()=>{fs.writeFileSync(bad,'');process.exit(1)});fs.writeFileSync(ready,'');
    const timer=setInterval(()=>{if(fs.existsSync(stop)){fs.writeFileSync(saved,'complete');clearInterval(timer)}},5)`;
    const leader = `const fs=require('node:fs'); const [ready,saver,...args]=process.argv.slice(1);
    const child=require('node:child_process').spawn(process.execPath,['-e',saver,...args],{stdio:'inherit'});
    const timer=setInterval(()=>{if(fs.existsSync(args[0])){clearInterval(timer);
    process.on('SIGTERM',()=>{fs.writeFileSync(args[1],''); child.on('exit',()=>process.exit(0))});
    fs.writeFileSync(ready,'')}},5)`;
    const { child, finished } = f.inject(
      js(leader, ready, saver, saverReady, stop, saved, interrupted),
      "run"
    );
    await waitFile(ready);
    child.kill("SIGTERM");
    const result = await finished;
    assert.equal(result.status, 143, result.stderr);
    assert.equal(read(saved), "complete");
    assert.isFalse(existsSync(interrupted));
  })
);

it.concurrent(
  "waits on startup stat failure without launching and can be interrupted",
  withFixture(async (f) => {
    const file = f.path("launched");
    const { child, finished, logs } = f.inject(marker(file), "error");
    await waitFor(() => logs().includes("waiting for launch headroom"));
    assert.isFalse(existsSync(file));
    child.kill("SIGTERM");
    assert.equal((await finished).status, 143);
  })
);

it(
  "parses Linux procfs and returns only descendant group leaders",
  withFixture(async (f) => {
    const proc = f.path("proc");
    for (const [pid, parent, group] of [
      [100, 1, 100],
      [101, 100, 101],
      [102, 101, 101],
      [300, 1, 300],
    ]) {
      mkdirSync(f.path(`proc/${pid}`), { recursive: true });
      writeFileSync(
        f.path(`proc/${pid}/stat`),
        `${pid} (name with ) parentheses) S ${parent} ${group} 0 0`
      );
    }
    assert.equal(await parentPid(102, proc), 101);
    assert.deepEqual(await descendantGroups(100, proc), new Set([100, 101]));
  })
);

it.concurrent(
  "returns 127 for missing executables directly and through a nested exec",
  withFixture(async (f) => {
    const missing = f.path("no-executable");
    assert.equal((await f.cli([missing])).status, 127);
    assert.equal(
      (await f.cli(spawnNested(nested("cargo", [missing])))).status,
      127
    );
    const env = {
      ...f.env,
      WORK_RESOURCE_GUARD: "0",
      PATH: f.root,
      NODE_OPTIONS: '"bad',
    };
    assert.equal((await f.cli(["missing"], "run", env)).status, 127);
    writeFileSync(f.path("not-executable"), "exit 0");
    assert.equal((await f.cli(["not-executable"], "run", env)).status, 126);
    makeExecutable(f.path("invalid-format"), "exit 0");
    assert.equal((await f.cli(["invalid-format"], "run", env)).status, 126);
    makeExecutable(f.path("real"), '#!/bin/sh\nprintf %s "$NODE_OPTIONS"\n');
    const result = await f.cli(["real"], "run", env);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, env.NODE_OPTIONS);
  })
);

it.effect("accepts exact watermarks", () =>
  Effect.gen(function* exactWatermarks() {
    const config = configFromEnv({});
    assert.isTrue(yield* hasSpace(config, 100, () => 100));
    assert.isFalse(yield* hasSpace(config, 100, () => 99));
    assert.isTrue(yield* hasSpace(config, 80, () => 80));
  })
);

it.concurrent(
  "does not lock or modify the environment for read-only queries",
  withFixture(async (f) => {
    const query = f.path("query");
    makeExecutable(
      query,
      `#!${node}\nconsole.log(JSON.stringify([process.argv.slice(2),process.env.CARGO_BUILD_JOBS]));process.exitCode=13\n`
    );
    const args = ["view", "package-name", "--json"];
    const result = await f.cli([query, ...args], "build", {
      ...f.env,
      WORK_GUARD_PATH: "/does-not-exist",
    });
    assert.equal(result.status, 13, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [args, null]);
    assert.isFalse(existsSync(f.config.lockPath));
    assert.isTrue(readonlyCommand("cargo", ["metadata", "--no-deps"]));
    assert.isTrue(readonlyCommand("docker", ["inspect", "container"]));
    assert.isTrue(readonlyCommand("bun", ["pm", "ls"]));
    assert.isTrue(readonlyCommand("pnpm", ["config", "get", "registry"]));
    assert.isFalse(readonlyCommand("make", ["-n"]));
    assert.isFalse(
      readonlyCommand("docker", ["buildx", "inspect", "--bootstrap"])
    );
  })
);

it.concurrent(
  "stops a nested build session before the server wrapper dies",
  withFixture(async (f) => {
    const { command, ready } = f.stubbornGroup();
    const child = f.inject(spawnNested(nested("npm", command)), "run", ready);
    await waitFile(ready);
    assert.equal((await child.finished).status, 75);
    await assertGroupDead(ready);
  })
);

it.concurrent(
  "cleans up same-group background writers when the leader exits",
  withFixture(async (f) => {
    const ready = f.path("background");
    const result = await f.cli(
      js(
        `const p=require('node:child_process').spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});
    require('node:fs').writeFileSync(process.argv[1],String(p.pid));process.exit(21)`,
        ready
      )
    );
    assert.equal(result.status, 21);
    await waitFor(() => !alive(Number(read(ready))));
  })
);

it.concurrent(
  "handles signals and low space while waiting for a build slot",
  withFixture(async (f) => {
    const ready = f.path("ready");
    const holder = f.start(server(ready));
    await waitFile(ready);
    const waiting = f.start(js("console.log('never')"));
    await waitFor(() =>
      waiting.logs().includes("waiting for shared build slot")
    );
    waiting.child.kill("SIGTERM");
    assert.equal((await waiting.finished).status, 143);
    const low = f.path("queue-low");
    const refused = f.inject(js("console.log('never')"), "build", low);
    await waitFor(() =>
      refused.logs().includes("waiting for shared build slot")
    );
    assert.isNull(refused.child.exitCode);
    writeFileSync(low, "");
    assert.equal((await refused.finished).status, 75);
    holder.child.kill("SIGTERM");
    const result = await holder.finished;
    assert.equal(result.status, 143, result.stderr);
  })
);

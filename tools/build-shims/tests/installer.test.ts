import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { assert } from "vitest";

import {
  fixture,
  makeExecutable,
  node,
  read,
  shimPath,
} from "../../resource-guard/tests/test-fixtures.ts";
import { install } from "../installer.ts";

const usingFixture = (
  run: (f: ReturnType<typeof fixture>) => Effect.Effect<void, unknown>
) =>
  Effect.gen(function* runInFixture() {
    const f = fixture();
    try {
      yield* run(f);
    } finally {
      yield* Effect.promise(f.cleanup);
    }
  });

it.effect("does not create files when out of scope", () =>
  usingFixture((f) =>
    Effect.gen(function* disabledScope() {
      const root = f.path("guard");
      const result = yield* install(
        root,
        { ...f.env, WORK_RESOURCE_SCOPE: "personal" },
        "/unused"
      );
      assert.deepEqual(result, {});
      assert.isFalse(existsSync(root));
    })
  )
);

it.effect(
  "installs real shims without moving a launcher and preserves argv and status",
  () =>
    usingFixture((f) =>
      Effect.gen(function* preservesArguments() {
        const real = f.path("real tools");
        mkdirSync(real);
        const executable = f.path("real tools/npm");
        const source = `#!${node}\nconsole.log(JSON.stringify(process.argv.slice(2)));process.exitCode=23\n`;
        makeExecutable(executable, source);
        const root = f.path("guard");
        const map = f.path("guard/commands.json");
        const shim = f.path("guard/bin/npm");
        const env = {
          ...f.env,
          PATH: `${real}:${f.env.PATH ?? "/bin:/usr/bin"}`,
          WORK_GUARD_COMMAND_MAP: map,
        };
        const commands = yield* install(root, env, shimPath);
        assert.equal(commands.npm, executable);
        assert.equal(read(executable), source);
        assert.isTrue(lstatSync(shim).isSymbolicLink());
        assert.equal(JSON.parse(read(map)).npm, executable);
        const args = [
          "run",
          "build",
          "space word",
          "quote'\"",
          "$(do-not-run)",
          "",
        ];
        const result = spawnSync(shim, args, {
          env,
          encoding: "utf-8",
          timeout: 7000,
        });
        assert.equal(result.status, 23, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), args);
        assert.notInclude(result.stderr, "do-not-run");
      })
    )
);

const profilePath = (scope: string, bin: string, initial: string): string => {
  const result = spawnSync(
    "/bin/sh",
    [
      "-c",
      '. "$1"; first="$PATH"; . "$1"; [ "$first" = "$PATH" ] || exit 1; printf "%s" "$PATH"',
      "profile-test",
      path.resolve("apps/shared/work-resource-guard-profile.sh"),
    ],
    {
      encoding: "utf-8",
      timeout: 5000,
      env: {
        ...process.env,
        WORK_RESOURCE_GUARD: "1",
        WORK_RESOURCE_SCOPE: scope,
        WORK_GUARD_SHIM_BIN: bin,
        PATH: initial,
      },
    }
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

it.effect("restores work shims ahead of system bins in the login profile", () =>
  usingFixture((f) =>
    Effect.sync(() => {
      const initial = `/usr/local/bin:/usr/bin:${f.root}`;
      assert.equal(
        profilePath("work", f.root, initial),
        `${f.root}:${initial}`
      );
    })
  )
);

it.effect("leaves personal PATH unchanged in the login profile", () =>
  usingFixture((f) =>
    Effect.sync(() => {
      assert.equal(
        profilePath("personal", f.root, "/usr/local/bin:/usr/bin"),
        "/usr/local/bin:/usr/bin"
      );
    })
  )
);

it.effect("requires installed shims before changing the login PATH", () =>
  usingFixture((f) =>
    Effect.sync(() => {
      assert.equal(
        profilePath("work", f.path("missing"), "/usr/local/bin:/usr/bin"),
        "/usr/local/bin:/usr/bin"
      );
    })
  )
);

it.effect("refuses symlinked output directories", () =>
  usingFixture((f) =>
    Effect.gen(function* refusesSymlink() {
      const link = f.path("guard");
      symlinkSync(f.root, link);
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(install(link, f.env, "/unused")))
      );
    })
  )
);

import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import type { Process } from "@homelab/process/process";
import type { FileSystem, Path } from "effect";
import { Cause, Effect, Exit, Layer, Option } from "effect";
import { afterEach, assert } from "vitest";

import {
  askpassScript,
  credentialHelper,
  GIT_ASKPASS,
  setupGhCli,
  setupGitAuth,
} from "../src/auth.ts";
import { decodeSettings } from "../src/config.ts";
import { WorkspaceError } from "../src/errors.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

const makeRoot = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "homelab-workspace-"));
  roots.push(root);
  return root;
};

const gitResult = (exitCode: number): CommandResult => ({
  command: "git",
  exitCode,
  stderr: "",
  stdout: "",
});

const withServices = <A, E>(
  script: ReturnType<typeof makeProcessScript>,
  effect: Effect.Effect<A, E, Process | FileSystem.FileSystem | Path.Path>
): Effect.Effect<A, E> =>
  Effect.provide(
    effect,
    Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      makeProcessFake(script)
    )
  );

const firstError = <A, R>(
  effect: Effect.Effect<A, WorkspaceError, R>
): Effect.Effect<WorkspaceError, never, R> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    return error instanceof WorkspaceError
      ? Effect.succeed(error)
      : Effect.die(new Error("expected a typed WorkspaceError"));
  });

it.effect("no token means no askpass helper and no git call", () =>
  Effect.gen(function* noToken() {
    const root = makeRoot();
    const script = makeProcessScript();
    const settings = yield* decodeSettings({ DATA_DIR: root });
    const setup = yield* withServices(script, setupGitAuth(settings));
    assert.isUndefined(setup.askpass);
    assert.deepEqual(setup.environment, {});
    assert.lengthOf(script.calls, 0);
  })
);

it.effect(
  "an environment token writes a 0700 helper and leaves git alone",
  () =>
    Effect.gen(function* environmentToken() {
      const root = makeRoot();
      const script = makeProcessScript();
      const settings = yield* decodeSettings({
        DATA_DIR: root,
        GITHUB_TOKEN: "env-token",
      });
      const setup = yield* withServices(script, setupGitAuth(settings));
      assert.isDefined(setup.askpass);
      assert.equal(setup.environment[GIT_ASKPASS], setup.askpass);
      assert.isUndefined(setup.credentialHelper);
      assert.lengthOf(script.calls, 0);
      const askpass = setup.askpass ?? "";
      assert.equal(statSync(askpass).mode % 0o1000, 0o700);
      assert.equal(readFileSync(askpass, "utf-8"), askpassScript("env-token"));
      const prompted = spawnSync("sh", [askpass, "Password for 'x':"], {
        encoding: "utf-8",
      });
      assert.equal(prompted.stdout, "env-token\n");
      const username = spawnSync("sh", [askpass, "Username for 'x':"], {
        encoding: "utf-8",
      });
      assert.equal(username.stdout, "x-access-token\n");
    })
);

it.effect(
  "a token file wins and installs a helper that reads it at use time",
  () =>
    Effect.gen(function* tokenFileSetup() {
      const root = makeRoot();
      const tokenFile = path.join(root, "github-token");
      writeFileSync(tokenFile, "file-token\n");
      const script = makeProcessScript();
      script.results.push(gitResult(0));
      const settings = yield* decodeSettings({
        DATA_DIR: root,
        GITHUB_TOKEN: "env-token",
        GITHUB_TOKEN_FILE: tokenFile,
      });
      const setup = yield* withServices(script, setupGitAuth(settings));
      assert.equal(
        setup.askpass === undefined ? "" : readFileSync(setup.askpass, "utf-8"),
        askpassScript("file-token")
      );
      const helper = credentialHelper(tokenFile);
      assert.equal(setup.credentialHelper, helper);
      assert.deepEqual(script.calls[0]?.args, [
        "config",
        "--global",
        "credential.https://github.com.helper",
        helper,
      ]);
      const first = spawnSync("sh", ["-c", helper.replace(/^!/u, "")], {
        encoding: "utf-8",
      });
      assert.equal(
        first.stdout,
        "username=x-access-token\npassword=file-token\n"
      );
      writeFileSync(tokenFile, "rotated\n");
      const second = spawnSync("sh", ["-c", helper.replace(/^!/u, "")], {
        encoding: "utf-8",
      });
      assert.equal(
        second.stdout,
        "username=x-access-token\npassword=rotated\n"
      );
    })
);

it.effect("an empty token file suppresses the environment token", () =>
  Effect.gen(function* emptyTokenFile() {
    const root = makeRoot();
    const tokenFile = path.join(root, "github-token");
    writeFileSync(tokenFile, "\n\n");
    const script = makeProcessScript();
    const settings = yield* decodeSettings({
      DATA_DIR: root,
      GITHUB_TOKEN: "env-token",
      GITHUB_TOKEN_FILE: tokenFile,
    });
    const setup = yield* withServices(script, setupGitAuth(settings));
    assert.isUndefined(setup.askpass);
    assert.deepEqual(setup.environment, {});
    assert.lengthOf(script.calls, 0);
  })
);

it.effect("an unreadable token file falls back to the environment", () =>
  Effect.gen(function* unreadableTokenFile() {
    const root = makeRoot();
    const script = makeProcessScript();
    const settings = yield* decodeSettings({
      DATA_DIR: root,
      GITHUB_TOKEN: "env-token",
      GITHUB_TOKEN_FILE: path.join(root, "missing"),
    });
    const setup = yield* withServices(script, setupGitAuth(settings));
    assert.equal(
      setup.askpass === undefined ? "" : readFileSync(setup.askpass, "utf-8"),
      askpassScript("env-token")
    );
    assert.isUndefined(setup.credentialHelper);
    assert.lengthOf(script.calls, 0);
  })
);

it.effect("a failed git config is a typed git error", () =>
  Effect.gen(function* gitConfigFailure() {
    const root = makeRoot();
    const tokenFile = path.join(root, "github-token");
    writeFileSync(tokenFile, "file-token\n");
    const script = makeProcessScript();
    script.results.push(gitResult(1));
    const settings = yield* decodeSettings({
      DATA_DIR: root,
      GITHUB_TOKEN_FILE: tokenFile,
    });
    const error = yield* withServices(
      script,
      firstError(setupGitAuth(settings))
    );
    assert.equal(error.kind, "git");
  })
);

it.effect("a writer token becomes GH_TOKEN and absence leaves it unset", () =>
  Effect.gen(function* writerToken() {
    const root = makeRoot();
    const writer = path.join(root, "writer-token");
    writeFileSync(writer, "writer-token\n");
    const present = yield* decodeSettings({
      DATA_DIR: root,
      GITHUB_WRITER_TOKEN_FILE: writer,
    });
    const value = yield* withServices(makeProcessScript(), setupGhCli(present));
    assert.isTrue(Option.isSome(value));
    assert.equal(
      Option.getOrElse(value, () => ""),
      "writer-token"
    );
    const absent = yield* decodeSettings({ DATA_DIR: root });
    const none = yield* withServices(makeProcessScript(), setupGhCli(absent));
    assert.isTrue(Option.isNone(none));
  })
);

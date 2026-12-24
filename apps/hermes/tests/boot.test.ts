import { NodeServices } from "@effect/platform-node";
import { describe, it } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Effect, FileSystem, Layer, Path } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { assert } from "vitest";

import { boot } from "../src/boot.ts";
import type { Environment } from "../src/boot.ts";
import { skillsStatusLine } from "../src/skills-status.ts";

const layer = Layer.provideMerge(ProcessLive, NodeServices.layer);

const fixture = Effect.gen(function* makeFixture() {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "hermes-" });
  const home = `${root}/home`;
  const hermesHome = `${root}/hermes`;
  yield* fs.makeDirectory(home, { recursive: true });
  yield* fs.makeDirectory(hermesHome, { recursive: true });
  const run = (environment: Environment = {}) =>
    boot({
      environment: {
        DATA_DIR: root,
        HERMES_HOME: hermesHome,
        HOME: home,
        ...environment,
      },
      homelabCheckout: `${root}/homelab`,
      sidecarSource: `${root}/sidecar`,
    });
  return { fs, hermesHome, home, root, run };
});

describe("hermes boot", () => {
  it.effect("idles until hermes is configured", () =>
    Effect.gen(function* idles() {
      const { run } = yield* fixture;
      const handover = yield* run();
      assert.strictEqual(handover.command, "sleep");
      assert.deepStrictEqual(handover.args, ["infinity"]);
    }).pipe(Effect.provide(layer))
  );

  it.effect("starts the gateway or HERMES_COMMAND once configured", () =>
    Effect.gen(function* starts() {
      const { fs, hermesHome, run } = yield* fixture;
      yield* fs.writeFileString(`${hermesHome}/config.yaml`, "");
      const gateway = yield* run({ HERMES_COMMAND: "" });
      assert.deepStrictEqual(
        [gateway.command, ...gateway.args],
        ["hermes", "gateway"]
      );
      assert.strictEqual(gateway.environment.HERMES_HOME, hermesHome);
      const custom = yield* run({ HERMES_COMMAND: " sleep   infinity " });
      assert.deepStrictEqual(
        [custom.command, ...custom.args],
        ["sleep", "infinity"]
      );
    }).pipe(Effect.provide(layer))
  );

  it.effect("scrubs dotfiles, seeds SOUL.md once and syncs the sidecar", () =>
    Effect.gen(function* prepares() {
      const { fs, hermesHome, home, root, run } = yield* fixture;
      yield* fs.writeFileString(
        `${home}/.bashrc`,
        "alias ll=ls\nexport GH_TOKEN=abc\nexport MY_SECRET=x\n"
      );
      yield* fs.writeFileString(`${home}/.profile`, "umask 022\n\n");
      yield* fs.makeDirectory(`${root}/sidecar`);
      for (const name of ["index.mjs", "package.json", "notes.txt"]) {
        yield* fs.writeFileString(`${root}/sidecar/${name}`, name);
      }
      yield* run();
      yield* run();
      assert.strictEqual(
        yield* fs.readFileString(`${home}/.bashrc`),
        "alias ll=ls\n"
      );
      assert.strictEqual(
        yield* fs.readFileString(`${home}/.profile`),
        "umask 022\n\n"
      );
      const soul = yield* fs.readFileString(`${hermesHome}/SOUL.md`);
      assert.lengthOf(soul.split("operator:credential-contract"), 2);
      assert.sameMembers(
        yield* fs.readDirectory(`${hermesHome}/photon/sidecar`),
        ["index.mjs", "package.json"]
      );
      assert.match(
        yield* fs.readFileString(`${home}/.codex/.persistence-probe`),
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/u
      );
    }).pipe(Effect.provide(layer))
  );

  it.effect("reports the last skills sync without failing", () =>
    Effect.gen(function* reports() {
      const { fs, root } = yield* fixture;
      const file = `${root}/status.json`;
      assert.match(yield* skillsStatusLine(file), /no status file/u);
      yield* fs.writeFileString(file, "{");
      assert.match(yield* skillsStatusLine(file), /unreadable status/u);
      yield* fs.writeFileString(
        file,
        '{"ok":true,"ref":"main","commit":"0123456789","time":"t"}'
      );
      assert.strictEqual(
        yield* skillsStatusLine(file),
        "skills-sync: OK ref=main commit=0123456 at t"
      );
      yield* fs.writeFileString(
        file,
        `{"ok":false,"time":"t","error":"${"e".repeat(400)}"}`
      );
      assert.strictEqual(
        yield* skillsStatusLine(file),
        `WARNING: skills-sync STALE — last sync FAILED at t: ${"e".repeat(300)}`
      );
    }).pipe(Effect.provide(layer))
  );

  it.live("replaces itself with the command, signals restored", () =>
    Effect.gen(function* replaces() {
      const { fs, hermesHome, home, root } = yield* fixture;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner;
      yield* fs.writeFileString(`${hermesHome}/config.yaml`, "");
      const main = path.join(import.meta.dirname, "../src/main.ts");
      const start = (command: string) =>
        ChildProcess.make(process.execPath, [main], {
          env: {
            DATA_DIR: root,
            GH_TOKEN: "",
            GITHUB_TOKEN: "",
            GITHUB_TOKEN_FILE: "",
            HERMES_COMMAND: command,
            HERMES_HOME: hermesHome,
            HOME: home,
            WORKSPACE_REPOS: "",
          },
          extendEnv: true,
        });
      const output = yield* spawner.string(
        start("grep SigIgn /proc/self/status")
      );
      assert.match(output, /SigIgn:\s+0+\n/u);
      assert.strictEqual(
        yield* spawner.exitCode(start("no-such-hermes-command")),
        127
      );
    }).pipe(Effect.provide(layer))
  );
});

import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { assert } from "vitest";

import { installProfiles } from "./install.ts";

const appArmorFile = "cri-containerd-t3.apparmor";
const seccompFile = "chrome-sandbox-seccomp.json";
const sysctlFile = "99-t3-userns.conf";
const appArmorPath = "etc/apparmor.d/cri-containerd-t3";
const seccompPath = `var/lib/kubelet/seccomp/${seccompFile}`;
const sysctlPath = `etc/sysctl.d/${sysctlFile}`;
const shortHostname = () => Effect.succeed("gkline-desktop");
const failIfRun = () => Effect.die("unexpected install command");

const withTemp = <A, E>(
  use: (
    root: string
  ) => Effect.Effect<A, E, FileSystem.FileSystem | ChildProcessSpawner>
): Effect.Effect<A, E | PlatformError> =>
  Effect.scoped(
    Effect.gen(function* useTemp() {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      return yield* use(root);
    })
  ).pipe(Effect.provide(NodeServices.layer));

it.effect(
  "refuses non-root callers and other nodes before running any commands",
  () =>
    Effect.gen(function* refuseHost() {
      const notRoot = yield* Effect.flip(
        installProfiles(import.meta.dirname, 1000, {
          run: failIfRun,
          shortHostname: () => Effect.die("unexpected hostname check"),
        })
      );
      assert.strictEqual(notRoot.message, "run as root");
      const wrongNode = yield* Effect.flip(
        installProfiles(import.meta.dirname, 0, {
          run: failIfRun,
          shortHostname: () => Effect.succeed("other"),
        })
      );
      assert.strictEqual(wrongNode.message, "wrong node");
    }).pipe(Effect.provide(NodeServices.layer))
);

it.effect(
  "preflights every file before installing and rejects dangling symlinks",
  () =>
    withTemp((targetRoot) =>
      Effect.gen(function* refuseLink() {
        const fs = yield* FileSystem.FileSystem;
        const target = path.join(targetRoot, sysctlPath);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.symlink("missing", target);
        const error = yield* Effect.flip(
          installProfiles(import.meta.dirname, 0, {
            run: failIfRun,
            shortHostname,
            targetRoot,
          })
        );
        assert.strictEqual(
          error.message,
          `profile path is a symlink: ${target}`
        );
      })
    )
);

it.effect("refuses divergent bytes and invalid UTF-8 JSON", () =>
  withTemp((targetRoot) =>
    Effect.gen(function* refuseDivergence() {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = path.join(targetRoot, "source");
      const appArmor = path.join(targetRoot, appArmorPath);
      const seccomp = path.join(targetRoot, seccompPath);
      yield* fs.makeDirectory(sourceDir);
      yield* fs.makeDirectory(path.dirname(appArmor), { recursive: true });
      yield* fs.makeDirectory(path.dirname(seccomp), { recursive: true });
      const options = {
        run: failIfRun,
        shortHostname,
        targetRoot,
      };
      yield* fs.writeFile(
        path.join(sourceDir, appArmorFile),
        Uint8Array.of(0xfe)
      );
      yield* fs.writeFile(appArmor, Uint8Array.of(0xff));
      const different = yield* Effect.flip(
        installProfiles(sourceDir, 0, options)
      );
      assert.strictEqual(
        different.message,
        `existing profile differs: ${appArmor}`
      );

      yield* fs.writeFile(appArmor, Uint8Array.of(0xfe));
      yield* fs.writeFileString(path.join(sourceDir, seccompFile), '"�"');
      yield* fs.writeFile(seccomp, Uint8Array.of(0x22, 0xff, 0x22));
      const invalid = yield* Effect.flip(
        installProfiles(sourceDir, 0, options)
      );
      assert.strictEqual(
        invalid.message,
        `existing profile differs: ${seccomp}`
      );
    })
  )
);

it.effect(
  "reinstalls matching legacy profiles and applies AppArmor before sysctl",
  () =>
    withTemp((targetRoot) =>
      Effect.gen(function* reinstall() {
        const fs = yield* FileSystem.FileSystem;
        const sourceDir = path.join(targetRoot, "source");
        const appArmor = path.join(targetRoot, appArmorPath);
        const seccomp = path.join(targetRoot, seccompPath);
        const sysctl = path.join(targetRoot, sysctlPath);
        yield* fs.makeDirectory(sourceDir);
        yield* fs.makeDirectory(path.dirname(appArmor), { recursive: true });
        yield* fs.makeDirectory(path.dirname(seccomp), { recursive: true });
        yield* fs.makeDirectory(path.dirname(sysctl), { recursive: true });
        for (const [name, file] of [
          [appArmorFile, appArmor],
          [sysctlFile, sysctl],
        ] as const) {
          yield* fs.writeFile(path.join(sourceDir, name), Uint8Array.of(0xff));
          yield* fs.writeFile(file, Uint8Array.of(0xff));
        }
        yield* fs.writeFileString(
          path.join(sourceDir, seccompFile),
          '{"a":1,"b":[true]}'
        );
        yield* fs.writeFileString(seccomp, '{ "b": [true], "a": 1 }\n');
        const calls: string[][] = [];
        yield* installProfiles(sourceDir, 0, {
          run: (command, args) =>
            Effect.sync(() => {
              calls.push([command, ...args]);
            }),
          shortHostname,
          targetRoot,
        });
        assert.deepEqual(calls, [
          [
            "install",
            "-D",
            "-m",
            "0644",
            path.join(sourceDir, appArmorFile),
            appArmor,
          ],
          [
            "install",
            "-D",
            "-m",
            "0644",
            path.join(sourceDir, seccompFile),
            seccomp,
          ],
          [
            "install",
            "-D",
            "-m",
            "0644",
            path.join(sourceDir, sysctlFile),
            sysctl,
          ],
          ["apparmor_parser", "-r", appArmor],
          ["sysctl", "-w", "kernel.apparmor_restrict_unprivileged_userns=0"],
        ]);
      })
    )
);

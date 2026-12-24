import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { isMain } from "../src/cli.ts";

it("the entrypoint fallback distinguishes the script from imported modules", () => {
  assert.equal(isMain(pathToFileURL(process.argv[1] ?? "").href), true);
  assert.equal(isMain(import.meta.url), false);
  assert.equal(
    isMain(new URL("../src/inventory.ts", import.meta.url).href),
    false
  );
  const cli = fileURLToPath(new URL("../src/pilot.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--help"], {
    encoding: "utf-8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check-album/u);
});

it.live.each(["SIGINT", "SIGTERM"] as const)(
  "an interrupted Photos command fails on %s",
  (signal) =>
    Effect.gen(function* checkSignal() {
      const script = `
      import { run } from "./apps/photos/src/cli.ts";
      import { Console, Effect } from "effect";
      import { Command } from "effect/cli";
      run(Command.make("test", {}, () => Effect.andThen(Console.log("ready"), Effect.never)));
      setInterval(() => {}, 1000);
    `;
      const child = yield* Effect.acquireRelease(
        Effect.sync(() =>
          spawn(process.execPath, ["--input-type=module", "-e", script], {
            cwd: fileURLToPath(new URL("../../../", import.meta.url)),
            stdio: ["ignore", "pipe", "pipe"],
          })
        ),
        (running) => Effect.sync(() => running.kill("SIGKILL"))
      );
      const closed = once(child, "close");
      const ready = once(child.stdout, "data");
      const [output] = yield* Effect.promise(() =>
        Promise.race([ready, closed])
      );
      assert.equal(String(output).trim(), "ready");
      child.kill(signal);
      assert.deepEqual(yield* Effect.promise(() => closed), [130, null]);
    }),
  15_000
);

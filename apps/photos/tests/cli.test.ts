import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";

import { isMain } from "../src/cli.ts";

test("the entrypoint fallback distinguishes the script from imported modules", () => {
  assert.equal(isMain(import.meta.url), true);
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

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(
    `an interrupted Photos command fails on ${signal}`,
    { timeout: 15_000 },
    (t) => {
      const script = `
      import { run } from "./apps/photos/src/cli.ts";
      import { Console, Effect } from "effect";
      import { Command } from "effect/cli";
      run(Command.make("test", {}, () => Effect.andThen(Console.log("ready"), Effect.never)));
      setInterval(() => {}, 1000);
    `;
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", script],
        {
          cwd: fileURLToPath(new URL("../../../", import.meta.url)),
          stdio: ["ignore", "pipe", "pipe"],
        }
      );
      t.after(() => {
        child.kill("SIGKILL");
      });
      const closed = once(child, "close");
      const ready = once(child.stdout, "data");
      return Effect.runPromise(
        Effect.gen(function* checkSignal() {
          const [output] = yield* Effect.promise(() =>
            Promise.race([ready, closed])
          );
          assert.equal(String(output).trim(), "ready");
          child.kill(signal);
          assert.deepEqual(yield* Effect.promise(() => closed), [130, null]);
        })
      );
    }
  );
}

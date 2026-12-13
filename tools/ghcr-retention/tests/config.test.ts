/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { assert } from "vitest";

import { decodeSettings, DEFAULT_KEEP } from "../src/config.ts";

it.effect("an empty environment and no argument is a dry run keeping 20", () =>
  Effect.gen(function* () {
    const settings = yield* decodeSettings({}, []);
    assert.deepEqual(settings, { delete: false, keep: DEFAULT_KEEP });
  })
);

it.effect("an empty KEEP falls back to the default instead of zero", () =>
  Effect.gen(function* () {
    const settings = yield* decodeSettings({ KEEP: "" }, []);
    assert.equal(settings.keep, DEFAULT_KEEP);
  })
);

it.effect("reads KEEP and --delete", () =>
  Effect.gen(function* () {
    const settings = yield* decodeSettings({ KEEP: "5" }, ["--delete"]);
    assert.deepEqual(settings, { delete: true, keep: 5 });
  })
);

it.effect("a KEEP that is not a positive integer is refused", () =>
  Effect.gen(function* () {
    for (const value of ["0", "-1", "1.5", "twenty"]) {
      const exit = yield* Effect.exit(decodeSettings({ KEEP: value }, []));
      assert.isTrue(Exit.isFailure(exit));
    }
  })
);

it.effect("an unknown argument is refused", () =>
  Effect.gen(function* () {
    for (const args of [["--force"], ["--delete", "extra"]]) {
      const exit = yield* Effect.exit(decodeSettings({}, args));
      assert.isTrue(Exit.isFailure(exit));
    }
  })
);

it.effect("a bad setting surfaces as the config kind", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(decodeSettings({ KEEP: "0" }, []));
    assert.equal(error.kind, "config");
  })
);

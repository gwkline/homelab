import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";

const paletteTitles = (dev: boolean, flag: string) =>
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
      })
    );
    vi.stubEnv("DEV", dev);
    vi.stubEnv("VITE_CONSOLE_GALLERY", flag);
    vi.resetModules();
    const { commandListOf } = yield* Effect.promise(
      () => import("../web/src/shell/command-index.ts")
    );
    return commandListOf([], []).map((command) => command.title);
  });

it.effect("leaves the gallery out of the production command palette", () =>
  Effect.gen(function* () {
    assert.notInclude(yield* paletteTitles(false, ""), "Design Gallery");
  })
);

it.effect.each([
  { dev: true, flag: "" },
  { dev: false, flag: "true" },
])("lists the gallery when dev=$dev flag=$flag", ({ dev, flag }) =>
  Effect.gen(function* () {
    assert.include(yield* paletteTitles(dev, flag), "Design Gallery");
  })
);

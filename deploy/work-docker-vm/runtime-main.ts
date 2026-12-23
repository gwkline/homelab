import { parseArgs } from "node:util";

import { Console, Effect } from "effect";

import { readConfig } from "./config.ts";
import { hostError } from "./error.ts";
import { main } from "./host.ts";
import { guard, reset, start, watch } from "./runtime.ts";
import { powerdown, proxy } from "./transport.ts";

const usage =
  "Usage: runtime.mjs {start,watch,guard,reset,powerdown,proxy} CONFIG [--fixture-available BYTES]";
const runtime = Effect.gen(function* runtime() {
  const { positionals, values } = yield* Effect.try({
    catch: () => hostError(usage),
    try: () =>
      parseArgs({
        allowPositionals: true,
        options: {
          "fixture-available": { type: "string" },
          help: { short: "h", type: "boolean" },
        },
      }),
  });
  if (values.help) {
    return yield* Console.log(usage);
  }
  const [mode, file] = positionals;
  const fixture = values["fixture-available"];
  if (
    !file ||
    positionals.length !== 2 ||
    (fixture !== undefined && !/^[+-]?\d+$/u.test(fixture))
  ) {
    return yield* Effect.fail(hostError(usage));
  }
  const { config } = yield* readConfig(file);
  switch (mode) {
    case "start": {
      return yield* start(config);
    }
    case "watch": {
      return yield* watch(config);
    }
    case "guard": {
      return yield* guard(
        config,
        fixture === undefined ? undefined : Number(fixture)
      );
    }
    case "reset": {
      return yield* reset(config);
    }
    case "powerdown": {
      return yield* powerdown();
    }
    case "proxy": {
      return yield* proxy(config);
    }
    default: {
      return yield* Effect.fail(hostError(usage));
    }
  }
});

main(import.meta.url, runtime);

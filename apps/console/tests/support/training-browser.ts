// @effect-diagnostics asyncFunction:off
import assert from "node:assert/strict";
import { once } from "node:events";

import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import { Config, Effect } from "effect";

import { setTrainingSchemaVersion } from "./training-run.ts";
import { syntheticServing } from "./training-serving.ts";

const serving = syntheticServing(false);
serving.failReadback = false;
serving.server.listen(0, "127.0.0.1");
await once(serving.server, "listening");
const address = serving.server.address();
assert.ok(address && typeof address !== "string");

const receive = async (command: unknown) => {
  if (command === "healthy" || command === "unhealthy") {
    serving.unhealthy = command === "unhealthy";
  } else if (command === "malform" || command === "restore") {
    // slop: the child process entry point owns the disposable database writes.
    await Effect.runPromise(
      Effect.gen(function* () {
        const url = yield* Config.Redacted("CONSOLE_TRAINING_DATABASE_URL");
        yield* setTrainingSchemaVersion(command === "malform" ? 2 : 1).pipe(
          Effect.provide(layer({ ...DEFAULT_PG_CONFIG, url }))
        );
      })
    );
  } else {
    assert.fail("Unsupported synthetic Training fixture command");
  }
  process.send?.(command);
};

process.on("message", (command) => {
  void receive(command);
});
process.send?.(address.port);

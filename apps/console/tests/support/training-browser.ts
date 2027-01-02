// @effect-diagnostics asyncFunction:off
import assert from "node:assert/strict";
import { once } from "node:events";

import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import { Config, Effect } from "effect";

import {
  browserPromotionId,
  browserPromotionResult,
  clearBrowserPromotion,
  grantReconciliationRead,
  requestBrowserPromotion,
  setArtifactViewVisible,
} from "./training-outcomes.ts";
import { setTrainingSchemaVersion } from "./training-run.ts";
import { syntheticServing } from "./training-serving.ts";

const serving = syntheticServing(false);
serving.failReadback = false;
serving.server.listen(0, "127.0.0.1");
await once(serving.server, "listening");
const address = serving.server.address();
assert.ok(address && typeof address !== "string");

const databaseCommand = (command: unknown) => {
  switch (command) {
    case "malform": {
      return setTrainingSchemaVersion(2);
    }
    case "restore": {
      return setTrainingSchemaVersion(1);
    }
    case "pending": {
      serving.rememberCompensation(browserPromotionId);
      return requestBrowserPromotion;
    }
    case "clear-pending": {
      return clearBrowserPromotion;
    }
    case "recovered": {
      return Effect.map(browserPromotionResult, (result) => {
        assert.equal(result, "rolled-back");
      });
    }
    case "grant-reconciliation": {
      return grantReconciliationRead;
    }
    case "hide-artifacts": {
      return setArtifactViewVisible(false);
    }
    case "show-artifacts": {
      return setArtifactViewVisible(true);
    }
    default: {
      return assert.fail("Unsupported synthetic Training fixture command");
    }
  }
};

const receive = async (command: unknown) => {
  if (command === "healthy" || command === "unhealthy") {
    serving.unhealthy = command === "unhealthy";
  } else if (command === "unlisted-serving") {
    serving.version = "out-of-band-version";
  } else {
    // slop: the child process entry point owns the disposable database writes.
    await Effect.runPromise(
      Effect.gen(function* () {
        const url = yield* Config.Redacted("CONSOLE_TRAINING_DATABASE_URL");
        yield* databaseCommand(command).pipe(
          Effect.provide(layer({ ...DEFAULT_PG_CONFIG, url }))
        );
      })
    );
  }
  process.send?.(command);
};

process.on("message", (command) => {
  void receive(command);
});
process.send?.(address.port);

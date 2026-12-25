import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { StoreUnavailableError, storeUnavailable } from "./store-error.ts";

it("a store failure keeps its name, message, and type", () => {
  const error = storeUnavailable("database down");

  assert.equal(error.name, "StoreUnavailableError");
  assert.equal(error.message, "database down");
  assert.equal(error._tag, "StoreUnavailableError");
  assert.ok(error instanceof StoreUnavailableError);
});

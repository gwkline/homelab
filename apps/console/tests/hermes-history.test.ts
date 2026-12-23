import { ActionError } from "@homelab/api/actions";
import type { HermesRun } from "@homelab/api/actions";
import { Cause, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vitest";

import { readHermesHistory } from "../web/src/hermes/hermes-history.ts";

const run: HermesRun = {
  endedAt: null,
  id: "backup-check",
  prompt: "Check backups",
  source: "api_server",
  startedAt: "2026-12-22T10:07:00Z",
  status: "running",
  summary: null,
  task: "Check backups",
};

it("distinguishes initial loading from an empty run history", () => {
  expect(readHermesHistory(AsyncResult.initial())).toEqual({
    rows: [],
    state: "connecting",
  });
  expect(readHermesHistory(AsyncResult.success([]))).toEqual({
    rows: [],
    state: "live",
  });
});

it("keeps prior runs on an outage but drops them if access is denied", () => {
  const previous = Option.some(AsyncResult.success([run]));
  expect(
    readHermesHistory(
      AsyncResult.failureWithPrevious(
        Cause.fail(new ActionError({ code: "unavailable" })),
        { previous }
      )
    )
  ).toEqual({ rows: [run], state: "down" });
  expect(
    readHermesHistory(
      AsyncResult.failureWithPrevious(
        Cause.fail(new ActionError({ code: "forbidden" })),
        { previous }
      )
    )
  ).toEqual({ rows: [], state: "denied" });
});

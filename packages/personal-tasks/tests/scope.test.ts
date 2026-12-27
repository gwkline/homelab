// @effect-diagnostics asyncFunction:off -- exercises the Promise-facing caller boundary
import { Effect } from "effect";
import { expect, test } from "vitest";

import { makeInMemoryPersonalTaskStore } from "../src/index.ts";
import { now, owner, taskInput } from "./fixture.ts";

const run = Effect.runPromise;

test("only admits manual or separately approved owner/source pairs; creation is owner scoped and idempotent", async () => {
  const sourceId = "approved-fixture";
  const store = makeInMemoryPersonalTaskStore(() => now, [{ owner, sourceId }]);
  const first = await run(store.createTask(taskInput));
  expect(first).toMatchObject({
    owner,
    revision: 0,
    deadline: taskInput.deadline,
    evidenceRefs: [],
    idempotencyKey: taskInput.idempotencyKey,
    state: "pending",
  });
  expect(
    await run(store.createTask({ ...taskInput, title: "Duplicate" }))
  ).toEqual(first);
  const otherOwner = "other-fixture-owner";
  const other = await run(
    store.createTask({ ...taskInput, owner: otherOwner })
  );
  expect(other.id).not.toBe(first.id);
  expect(await run(store.listTasks(otherOwner))).toEqual([other]);
  expect(await run(store.listTasks("absent-fixture-owner"))).toEqual([]);
  await expect(run(store.getTask(otherOwner, first.id))).rejects.toMatchObject({
    _tag: "TaskNotFoundError",
  });
  await expect(
    run(store.createTask({ ...taskInput, owner: " " }))
  ).rejects.toMatchObject({ _tag: "ScopeDeniedError" });
  for (const sourceProvenance of [
    undefined,
    null,
    "manual",
    { kind: "legacy", sourceId },
    { kind: "manual", sourceId: " " },
    { kind: "manual", otherSource: "mixed-fixture", sourceId },
    { kind: "approved-personal-source", sourceId: "unknown-fixture" },
  ]) {
    await expect(
      run(store.createTask({ ...taskInput, sourceProvenance }))
    ).rejects.toMatchObject({ _tag: "ScopeDeniedError" });
  }
  const sourceProvenance = { kind: "approved-personal-source", sourceId };
  await expect(
    run(store.createTask({ ...taskInput, owner: otherOwner, sourceProvenance }))
  ).rejects.toMatchObject({ _tag: "ScopeDeniedError" });
  expect(
    await run(
      store.createTask({
        ...taskInput,
        idempotencyKey: "approved",
        sourceProvenance,
      })
    )
  ).toMatchObject({ sourceProvenance });
});

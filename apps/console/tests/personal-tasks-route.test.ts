import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { PersonalTask } from "@homelab/personal-tasks";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { personalTasksRoutes } from "../server/src/personal/tasks-route.ts";
import {
  enabled,
  expectOwnerGate,
  expectProblem,
  fileSettings,
  json,
  other,
  personalApp,
  read,
  sentinel,
  temporaryDirectory,
} from "./support/personal-app.ts";

const tasks = "/api/personal/tasks";
const taskList = Schema.Array(PersonalTask);
const open = (settings?: Readonly<Record<string, string>>) =>
  personalApp(personalTasksRoutes(), settings);
const draft = {
  idempotencyKey: "synthetic-task",
  proposedCommitments: [{ id: "review", summary: "Review a sample checklist" }],
  sourceProvenance: { kind: "manual", sourceId: "console-fixture" },
  title: sentinel,
};
const evidenceRef = {
  digest: "synthetic-digest",
  id: "receipt",
  kind: "manual",
  recordedAt: "2028-03-15T00:00:00Z",
  uri: "https://example.test/synthetic-evidence",
};

it.effect("gates all task operations before parsing or accessing storage", () =>
  Effect.gen(function* () {
    const operations = [
      [tasks, {}],
      [`${tasks}/${sentinel}`, {}],
      [tasks, json("POST", draft)],
      ...["claim", "confirm-commitment", "block", "verify"].map(
        (action) =>
          [`${tasks}/${sentinel}/${action}`, json("POST", {})] as const
      ),
      [`${tasks}/recover`, { method: "POST" }],
    ] as const;
    yield* expectOwnerGate(open, "tasks", operations);
  })
);

it.effect(
  "records manual tasks, races claims, requires evidence and owner confirmation, and records blocks",
  () =>
    Effect.gen(function* () {
      const { request, observedLogs } = yield* open(enabled);
      expect(yield* read(yield* request(tasks), taskList)).toEqual([]);
      yield* expectProblem(
        yield* request(`${tasks}/${sentinel}`),
        404,
        "invalid"
      );
      yield* expectProblem(
        yield* request(tasks, json("POST", { ...draft, owner: other })),
        400,
        "invalid"
      );
      yield* expectProblem(
        yield* request(
          tasks,
          json("POST", {
            ...draft,
            sourceProvenance: {
              kind: "approved-personal-source",
              sourceId: sentinel,
            },
          })
        ),
        403,
        "unavailable"
      );
      const created = yield* request(tasks, json("POST", draft));
      expect(created.status).toBe(201);
      const task = yield* read(created, PersonalTask);
      expect(task).toMatchObject({
        owner: "owner",
        state: "pending",
        revision: 0,
      });
      expect(
        yield* read(yield* request(tasks, json("POST", draft)), PersonalTask)
      ).toEqual(task);
      const route = `${tasks}/${task.id}`;
      const claim = {
        claimantId: "synthetic-claimant",
        leaseDurationMs: 5000,
        expectedRevision: task.revision,
      };
      yield* expectProblem(
        yield* request(
          `${route}/claim`,
          json("POST", { ...claim, leaseDurationMs: 0 })
        ),
        400,
        "invalid"
      );
      const raced = yield* Effect.forEach(
        ["first", "second"],
        (claimantId) =>
          request(`${route}/claim`, json("POST", { ...claim, claimantId })),
        { concurrency: 2 }
      );
      expect(raced.map((response) => response.status).toSorted()).toEqual([
        200, 409,
      ]);
      const running = yield* read(yield* request(route), PersonalTask);
      const verify = {
        claimToken: running.activeClaim?.claimToken,
        expectedRevision: running.revision,
      };
      yield* expectProblem(
        yield* request(`${route}/verify`, json("POST", verify)),
        400,
        "invalid"
      );
      yield* expectProblem(
        yield* request(
          `${route}/verify`,
          json("POST", { ...verify, evidenceRef })
        ),
        409,
        "invalid"
      );
      const confirmed = yield* read(
        yield* request(
          `${route}/confirm-commitment`,
          json("POST", { commitmentId: "review" })
        ),
        PersonalTask
      );
      expect(confirmed.proposedCommitments).toEqual([
        expect.objectContaining({ confirmedByOwner: true }),
      ]);
      yield* expectProblem(
        yield* request(
          `${route}/verify`,
          json("POST", { ...verify, evidenceRef })
        ),
        409,
        "invalid"
      );
      const verified = yield* read(
        yield* request(
          `${route}/verify`,
          json("POST", {
            ...verify,
            evidenceRef,
            expectedRevision: confirmed.revision,
          })
        ),
        PersonalTask
      );
      expect(verified).toMatchObject({
        activeClaim: null,
        evidenceRefs: [evidenceRef],
        state: "verified",
      });

      const pending = yield* read(
        yield* request(
          tasks,
          json("POST", { ...draft, idempotencyKey: "second" })
        ),
        PersonalTask
      );
      const blocked = yield* read(
        yield* request(
          `${tasks}/${pending.id}/block`,
          json("POST", {
            expectedRevision: pending.revision,
            reason: "Needs manual review",
            escalate: true,
          })
        ),
        PersonalTask
      );
      expect(blocked).toMatchObject({
        blockedReason: "Needs manual review",
        escalation: { owner: "owner" },
        state: "blocked",
      });
      expect(yield* read(yield* request(tasks), taskList)).toEqual([
        verified,
        blocked,
      ]);
      expect(observedLogs).not.toHaveBeenCalled();
    })
);

it.effect(
  "reopens the task snapshot and recovers only expired claims on request",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "desk.json");
      const settings = fileSettings(file);
      const task = yield* Effect.scoped(
        Effect.gen(function* () {
          const { request } = yield* open(settings);
          const record = yield* read(
            yield* request(tasks, json("POST", draft)),
            PersonalTask
          );
          return yield* read(
            yield* request(
              `${tasks}/${record.id}/claim`,
              json("POST", { claimantId: "synthetic", leaseDurationMs: 1000 })
            ),
            PersonalTask
          );
        })
      );
      const { request } = yield* open(settings);
      expect(existsSync(file)).toBe(false);
      expect(existsSync(`${file}.tasks.json`)).toBe(true);
      expect(yield* read(yield* request(tasks), taskList)).toEqual([task]);
      const recover = () => request(`${tasks}/recover`, { method: "POST" });
      expect(yield* read(yield* recover(), taskList)).toEqual([]);
      yield* TestClock.adjust("1 second");
      const [recovered] = yield* read(yield* recover(), taskList);
      expect(recovered).toMatchObject({
        activeClaim: null,
        id: task.id,
        state: "pending",
      });
      expect(yield* read(yield* recover(), taskList)).toEqual([]);
      yield* expectProblem(
        yield* request(
          `${tasks}/${task.id}/verify`,
          json("POST", {
            claimToken: task.activeClaim?.claimToken,
            expectedRevision: task.revision,
            evidenceRef,
          })
        ),
        409,
        "invalid"
      );
    })
);

it.effect(
  "reports an unavailable task store when the snapshot parent is missing or not a directory",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const parent = path.join(directory, "not-a-directory");
      const { request } = yield* open(
        fileSettings(path.join(parent, "desk.json"))
      );
      yield* expectProblem(yield* request(tasks), 503, "unavailable");
      writeFileSync(parent, sentinel);
      yield* expectProblem(yield* request(tasks), 503, "unavailable");
    })
);

it.effect(
  "uses a dedicated task path override and redacts corrupt snapshots",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "tasks.json");
      writeFileSync(file, sentinel);
      const { request, observedLogs } = yield* open({
        ...fileSettings(""),
        CONSOLE_PERSONAL_TASKS_STORE_PATH: file,
      });
      yield* expectProblem(yield* request(tasks), 503, "unavailable");
      expect(observedLogs).not.toHaveBeenCalled();
    })
);

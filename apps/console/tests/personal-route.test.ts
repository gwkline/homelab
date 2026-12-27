import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import {
  PersonalDeskResponse,
  PersonalItem,
  personalApi,
} from "@homelab/api/personal";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  app,
  enabled,
  expectProblem,
  fileSettings,
  fixtureItem,
  itemPath,
  json,
  other,
  owner,
  read,
  sentinel,
  spyStore,
  temporaryDirectory,
} from "./support/personal-app.ts";

const operations = [
  [personalApi.desk, {}],
  [personalApi.items, json("POST", fixtureItem)],
  [itemPath("synthetic-id"), json("PATCH", { status: "done" })],
] as const;

it.effect(
  "does not touch storage unless explicitly enabled and configured",
  () =>
    Effect.gen(function* () {
      const store = spyStore();
      for (const config of [
        { CONSOLE_PERSONAL_OWNER: "owner" },
        { ...enabled, CONSOLE_PERSONAL_ENABLED: "false" },
        { CONSOLE_PERSONAL_ENABLED: "true" },
      ]) {
        const { request } = yield* app(config, store);
        for (const [route, init] of operations) {
          yield* expectProblem(yield* request(route, init), 503, "unavailable");
        }
      }
      expect(store.list).not.toHaveBeenCalled();
      expect(store.create).not.toHaveBeenCalled();
      expect(store.update).not.toHaveBeenCalled();
    })
);

it.effect(
  "refuses unauthenticated, wrong-owner, and cross-site traffic before storage",
  () =>
    Effect.gen(function* () {
      const store = spyStore();
      const { request } = yield* app(enabled, store);
      for (const [route, init] of operations) {
        yield* expectProblem(
          yield* request(route, init, null),
          403,
          "unavailable"
        );
        yield* expectProblem(
          yield* request(route, init, other),
          403,
          "unavailable"
        );
        yield* expectProblem(
          yield* request(route, init, owner, "cross-site"),
          403,
          "unavailable"
        );
      }
      expect(store.list).not.toHaveBeenCalled();
      expect(store.create).not.toHaveBeenCalled();
      expect(store.update).not.toHaveBeenCalled();
    })
);

it.effect(
  "creates, reviews, and ages each manual kind without outside services",
  () =>
    Effect.gen(function* () {
      const { request } = yield* app({
        ...enabled,
        CONSOLE_PERSONAL_STALE_HOURS: "1",
      });
      const initial = yield* request(personalApi.desk);
      expect(initial.status).toBe(200);
      expect(yield* read(initial, PersonalDeskResponse)).toMatchObject({
        items: [],
        lastUpdatedAt: null,
        lifetime: "ephemeral-memory",
        lifetimeNotice:
          "Nonpersistent preview: items live only in server memory and are cleared on restart.",
        state: "blank",
      });
      const kinds = [
        "decision",
        "commitment",
        "deadline",
        "delegated",
      ] as const;
      for (const kind of kinds) {
        const response = yield* request(
          personalApi.items,
          json("POST", { ...fixtureItem, kind })
        );
        expect(response.status).toBe(201);
        expect(yield* read(response, PersonalItem)).toMatchObject({
          ...fixtureItem,
          kind,
          reviewedAt: null,
        });
      }
      const ready = yield* read(
        yield* request(personalApi.desk),
        PersonalDeskResponse
      );
      expect(ready.items.map(({ kind }) => kind)).toEqual(kinds);
      expect(ready).toMatchObject({
        lifetime: "ephemeral-memory",
        state: "ready",
      });
      yield* TestClock.adjust("30 minutes");
      const reviewedAt = (yield* read(
        yield* request(personalApi.desk),
        PersonalDeskResponse
      )).asOf;
      for (const item of ready.items) {
        const response = yield* request(
          itemPath(item.id),
          json("PATCH", { reviewedAt, status: "done" })
        );
        expect(response.status).toBe(200);
        expect(yield* read(response, PersonalItem)).toMatchObject({
          id: item.id,
          reviewedAt,
          status: "done",
        });
      }
      yield* expectProblem(
        yield* request(itemPath("unknown"), json("PATCH", { status: "done" })),
        404,
        "invalid"
      );
      yield* TestClock.adjust("1 hour");
      expect(
        (yield* read(yield* request(personalApi.desk), PersonalDeskResponse))
          .state
      ).toBe("ready");
      yield* TestClock.adjust("1 millis");
      expect(
        yield* read(yield* request(personalApi.desk), PersonalDeskResponse)
      ).toMatchObject({
        lastUpdatedAt: reviewedAt,
        staleAfterHours: 1,
        state: "stale",
      });
    })
);

it.effect(
  "redacts bad JSON, identity claims, and rejected scopes before storage or logging",
  () =>
    Effect.gen(function* () {
      const store = spyStore();
      const { observedLogs, request } = yield* app(enabled, store);
      const malformed = { body: `{"title":"${sentinel}`, method: "POST" };
      const invalidRequests = [
        [personalApi.items, malformed],
        [
          personalApi.items,
          json("POST", { ...fixtureItem, sourceScope: ["manual", sentinel] }),
        ],
        [
          personalApi.items,
          json("POST", {
            ...fixtureItem,
            sourceScope: "legacy-mail",
            note: sentinel,
          }),
        ],
        [
          personalApi.items,
          json("POST", { ...fixtureItem, sourceScope: sentinel }),
        ],
        [
          personalApi.items,
          json("POST", {
            ...fixtureItem,
            sourceScope: undefined,
            title: sentinel,
          }),
        ],
        [personalApi.items, json("POST", { ...fixtureItem, owner: sentinel })],
        [itemPath(sentinel), json("PATCH", { user: sentinel })],
        [
          itemPath(sentinel),
          json("PATCH", { sourceScope: "legacy", note: sentinel }),
        ],
        [itemPath(sentinel), json("PATCH", { reviewedAt: sentinel })],
        [itemPath(sentinel), json("PATCH", {})],
      ] as const;
      for (const [route, init] of invalidRequests) {
        yield* expectProblem(yield* request(route, init), 400, "invalid");
      }
      expect(store.create).not.toHaveBeenCalled();
      expect(store.list).not.toHaveBeenCalled();
      expect(store.update).not.toHaveBeenCalled();
      expect(observedLogs).not.toHaveBeenCalled();
      yield* expectProblem(
        yield* request(personalApi.desk),
        503,
        "unavailable"
      );
      expect(store.list).toHaveBeenCalledExactlyOnceWith();
      expect(observedLogs).not.toHaveBeenCalled();
    })
);

it.effect(
  "returns invalid or unavailable for a broken file and never overwrites it",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "records.json");
      const { observedLogs, request } = yield* app(fileSettings(file));
      for (const invalid of [`[{ "${sentinel}`, `[{"owner":"${sentinel}"}]`]) {
        writeFileSync(file, invalid);
        yield* expectProblem(yield* request(personalApi.desk), 422, "invalid");
        yield* expectProblem(
          yield* request(personalApi.items, json("POST", fixtureItem)),
          422,
          "invalid"
        );
        expect(readFileSync(file, "utf-8")).toBe(invalid);
      }
      for (const invalidPath of [
        directory,
        path.join(directory, "missing", "records.json"),
        "",
      ]) {
        const broken = yield* app(fileSettings(invalidPath));
        yield* expectProblem(
          yield* broken.request(personalApi.desk),
          503,
          "unavailable"
        );
      }
      const linked = path.join(directory, "linked.json");
      symlinkSync(file, linked);
      const symlink = yield* app(fileSettings(linked));
      yield* expectProblem(
        yield* symlink.request(personalApi.desk),
        503,
        "unavailable"
      );
      expect(observedLogs).not.toHaveBeenCalled();
    })
);

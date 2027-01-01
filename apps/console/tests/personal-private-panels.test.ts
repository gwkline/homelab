import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Locator, TestHost, TestQuery } from "effect/ui/testing";
import { afterAll, beforeAll, expect, vi } from "vitest";

import { PersonalKnowledgePanel } from "../web/src/personal/knowledge-panel.ts";
import { ReminderPanel } from "../web/src/personal/reminder-panel.ts";
import {
  eligibility,
  eventKey,
  inboxPath,
  initialTime,
  note,
  origin,
  searchPath,
  setup,
  statusPath,
} from "./support/personal-private-app.ts";

beforeAll(() => {
  vi.stubGlobal("location", new URL(`${origin}/personal`));
});
afterAll(() => vi.unstubAllGlobals());

const privateResponse = Effect.fnUntraced(function* (
  response: Response,
  status: number
) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store, private");
  expect(response.headers.get("content-security-policy")).toBe(
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  return yield* Effect.promise(() => response.text());
});
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const searchBody = encodeJson({ query: "apricot" });
const unavailable = {
  lagMs: null,
  lastVerifiedSyncAt: null,
  status: "unavailable",
};

it.effect(
  "authorizes private knowledge freshness and cited search without logging contents",
  () =>
    Effect.gen(function* () {
      const { advance, index, log, request } = yield* setup();
      const status = yield* request(statusPath);
      expect(yield* privateResponse(status, 200)).toBe(
        encodeJson({
          lagMs: 0,
          lastVerifiedSyncAt: initialTime,
          optedOut: false,
          status: "fresh",
        })
      );
      expect(index.fixture.calls().adapter.search).toBe(0);
      advance(1001);
      const results = yield* request(searchPath, searchBody);
      expect(yield* privateResponse(results.clone(), 200)).toContain(note);
      expect(yield* Effect.promise(() => results.json())).toMatchObject({
        hits: [
          {
            citation: {
              endLine: 1,
              recordId: "record-a",
              revision: "revision-c",
              sourceId: "fixture-notes",
              startLine: 1,
              versionId: "version-b",
            },
            text: note,
          },
        ],
        lagMs: 1001,
        lastVerifiedSyncAt: initialTime,
        status: "stale",
      });
      expect(encodeJson(log)).not.toMatch(/apricot|orchard/iu);
    })
);

it.effect(
  "rejects non-owners, disabled searches and invalid bodies before reading the index",
  () =>
    Effect.gen(function* () {
      const denied = yield* setup({ login: "other@example.invalid" });
      const disabled = yield* setup({ config: {} });
      const invalid = yield* setup();
      const unapproved = yield* setup({ scope: "legacy" });
      const before = [denied, disabled, invalid, unapproved].map(({ index }) =>
        index.fixture.calls()
      );
      expect(
        yield* privateResponse(yield* denied.request(statusPath), 403)
      ).toBe("");
      expect(
        yield* privateResponse(
          yield* denied.request(searchPath, searchBody),
          403
        )
      ).toBe("");
      expect(
        yield* privateResponse(yield* disabled.request(statusPath), 200)
      ).toBe(
        encodeJson({
          lagMs: null,
          lastVerifiedSyncAt: null,
          optedOut: true,
          status: "unavailable",
        })
      );
      expect(
        yield* privateResponse(
          yield* disabled.request(searchPath, searchBody),
          409
        )
      ).toBe('{"optedOut":true}');
      for (const body of [
        "{",
        "{}",
        '{"query":17}',
        '{"query":" "}',
        encodeJson({ query: "a".repeat(16_384) }),
      ]) {
        expect(
          yield* privateResponse(yield* invalid.request(searchPath, body), 400)
        ).toBe('{"state":"invalid"}');
      }
      const deniedSource = yield* unapproved.request(
        searchPath,
        encodeJson({ ...eligibility, query: "apricot" })
      );
      expect(yield* Effect.promise(() => deniedSource.json())).toEqual({
        ...unavailable,
        hits: [],
      });
      expect(
        [denied, disabled, invalid, unapproved].map(({ index }) =>
          index.fixture.calls()
        )
      ).toEqual(before);
    })
);

const mountPanels = (fetch: typeof globalThis.fetch) =>
  Effect.gen(function* () {
    const reminders = yield* TestHost.mount(ReminderPanel, {});
    const knowledge = yield* TestHost.mount(PersonalKnowledgePanel, {});
    yield* TestHost.settle;
    const host = yield* TestHost.TestHost;
    return {
      knowledge,
      reminders,
      settle: TestHost.settle.pipe(
        Effect.provideService(TestHost.TestHost, host)
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(FetchHttpClient.Fetch, fetch),
        TestHost.layer(),
        TestQuery.layer()
      )
    )
  );

it.effect(
  "renders real fallback items and acknowledges receipt and read explicitly",
  () =>
    Effect.gen(function* () {
      const { fetch, request } = yield* setup();
      const { reminders, settle } = yield* mountPanels(fetch);
      expect(reminders.text()).toContain("fixture-ref");
      expect(reminders.text()).toContain(eventKey);
      expect(reminders.text()).toContain("queued");
      Locator.fire(reminders.get(Locator.text("Confirm receipt")), "click");
      yield* settle;
      expect(reminders.text()).toContain("received");
      expect(reminders.text()).not.toContain("Confirm receipt");
      Locator.fire(reminders.get(Locator.text("Mark read")), "click");
      yield* settle;
      expect(reminders.text()).not.toContain("Mark read");
      Locator.fire(reminders.get(Locator.text("Refresh inbox")), "click");
      yield* settle;
      const response = yield* request(inboxPath);
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        items: [{ state: "read" }],
      });
    })
);

it.effect(
  "searches the isolated fixture index and shows stale citations and no matches",
  () =>
    Effect.gen(function* () {
      const { advance, fetch } = yield* setup();
      const { knowledge, settle } = yield* mountPanels(fetch);
      expect(knowledge.text()).toContain("fresh");
      expect(knowledge.text()).toContain(initialTime);
      advance(1001);
      const input = Locator.tag("input");
      const form = Locator.tag("form");
      Locator.fire(knowledge.get(input), "input", { value: "apricot" });
      Locator.fire(knowledge.get(form), "submit");
      yield* settle;
      expect(knowledge.text()).toContain("stale");
      expect(knowledge.text()).toContain("1001 ms");
      expect(knowledge.text()).toContain(note);
      expect(knowledge.text()).toContain(
        "Source fixture-notes · record record-a · version version-b · revision revision-c · lines 1–1"
      );
      Locator.fire(knowledge.get(input), "input", { value: "unmatched" });
      Locator.fire(knowledge.get(form), "submit");
      yield* settle;
      expect(knowledge.text()).toContain("No matching notes");
      expect(knowledge.text()).not.toContain(note);
    })
);

it.effect(
  "distinguishes empty, unavailable, disabled, denied and request errors",
  () =>
    Effect.gen(function* () {
      const empty = yield* mountPanels((yield* setup({ seed: false })).fetch);
      expect(empty.reminders.text()).toContain("No reminders in the inbox");
      expect(empty.knowledge.text()).toContain("No notes are indexed");
      const unavailablePanels = yield* mountPanels(
        (yield* setup({ useDefaultIndex: true })).fetch
      );
      expect(unavailablePanels.knowledge.text()).toContain(
        "No verified personal index is available."
      );
      const disabled = yield* mountPanels((yield* setup({ config: {} })).fetch);
      expect(disabled.reminders.text()).toContain(
        "Reminder inbox is disabled."
      );
      expect(disabled.knowledge.text()).toContain(
        "Personal knowledge is disabled."
      );
      const denied = yield* mountPanels(
        (yield* setup({ login: "other@example.invalid" })).fetch
      );
      expect(denied.reminders.text()).toContain("Only the Console owner");
      expect(denied.knowledge.text()).toContain("Only the Console owner");
      const error = yield* mountPanels(() =>
        Promise.resolve(new Response("{}", { status: 500 }))
      );
      expect(error.reminders.text()).toContain(
        "Could not load Reminder inbox."
      );
      expect(error.knowledge.text()).toContain(
        "Could not load Personal knowledge."
      );
    })
);

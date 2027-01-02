import { it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { Locator, TestHost } from "effect/ui/testing";
import { afterAll, beforeAll, expect, vi } from "vitest";

import {
  runTrackerOperation,
  trackerMutations,
} from "../web/src/personal/tracker-client.ts";
import { PersonalTrackerPage } from "../web/src/personal/tracker-page.ts";
import { withPersonal } from "./support/personal-pages.ts";

beforeAll(() =>
  vi.stubGlobal("location", new URL("https://console.example.test/personal"))
);
afterAll(() => vi.unstubAllGlobals());

it.effect(
  "shows tracker decisions, proposals, and manual item controls using the real API",
  () =>
    withPersonal((settle) =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(PersonalTrackerPage, {});
        yield* settle;
        expect(root.text()).toContain("No tracker items yet");
        expect(root.text()).toContain("No reminder proposals.");
        const write = (
          mutation: ReturnType<typeof trackerMutations.close>,
          created = false
        ) => runTrackerOperation({ created, kind: "write", mutation });
        yield* write(
          trackerMutations.create({
            dedupeKey: "fixture-renewal",
            evidenceRefs: [],
            kind: "renewal",
            noticeDate: "1969-12-31",
            title: "Sample renewal",
          }),
          true
        );
        yield* write(
          trackerMutations.create({
            dedupeKey: "fixture-watch",
            evidenceRefs: [],
            kind: "price_watch",
            targetPrice: { amountMinor: 900, currency: "USD" },
            title: "Sample price watch",
          }),
          true
        );
        yield* write(
          trackerMutations.create({
            dedupeKey: "fixture-refund",
            evidenceRefs: [],
            kind: "refund",
            title: "Sample refund",
          }),
          true
        );
        const loaded = yield* runTrackerOperation({ kind: "read" });
        if (loaded._tag !== "Loaded") {
          return yield* Effect.fail("Expected tracker data");
        }
        const [renewal, priceWatch, refund] = loaded.data.items;
        if (
          renewal === undefined ||
          priceWatch === undefined ||
          refund === undefined
        ) {
          return yield* Effect.fail("Expected all tracker fixtures");
        }
        const evidenceRef = {
          id: "fixture-proof",
          label: "Sample receipt",
          recordedAt: "2028-01-20T00:00:00Z",
        };
        yield* write(
          trackerMutations.dates(renewal.id, {
            kind: "renewal",
            renewalDate: "2028-03-12",
          })
        );
        yield* write(
          trackerMutations.observe(priceWatch.id, {
            evidenceRef,
            observationId: "fixture-observation",
            price: { amountMinor: 800, currency: "USD" },
          })
        );
        yield* write(trackerMutations.confirmRefund(refund.id, evidenceRef));
        yield* write(
          trackerMutations.snooze(refund.id, "2028-06-01T00:00:00Z")
        );
        yield* write(trackerMutations.close(refund.id));
        expect(
          yield* Effect.result(
            write(
              trackerMutations.dates(renewal.id, {
                kind: "renewal",
                renewalDate: "bogus",
              })
            )
          )
        ).toEqual(Result.fail("invalid"));
        Locator.fire(root.get(Locator.text("Refresh tracker")), "click");
        yield* settle;
        expect(root.text()).toContain("Sample renewal · Renewal notice");
        expect(root.text()).toContain(
          "This screen does not send reminders externally"
        );
        expect(root.text()).toContain("Target reached");
        const watch = root.get(
          Locator.and(Locator.tag("button"), Locator.text("Sample price watch"))
        );
        Locator.fire(watch, "click");
        yield* settle;
        expect(root.text()).toContain("Record price observation");
        expect(root.text()).toContain("Sample receipt");
        expect(root.text()).toContain("Snooze item");
        Locator.fire(root.get(Locator.text("Close item")), "click");
        yield* settle;
        expect(root.text()).toContain("Confirm close");
      })
    )
);

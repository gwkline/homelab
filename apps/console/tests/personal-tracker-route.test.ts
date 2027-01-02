import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { TrackerItem } from "@homelab/personal-tracker";
import { Effect, Schema } from "effect";
import { expect } from "vitest";

import {
  enabled,
  expectOwnerGate,
  expectProblem,
  fileSettings,
  json,
  other,
  read,
  sentinel,
  temporaryDirectory,
} from "./support/personal-app.ts";
import {
  asOf,
  at,
  common,
  decisions,
  evidenceRef,
  items,
  open,
  readAfterRequest,
  tracker,
} from "./support/personal-tracker-app.ts";

const list = Schema.Array(TrackerItem);
const renewal = {
  ...common,
  dedupeKey: "renewal",
  kind: "renewal",
  noticeDate: "2028-03-12",
  renewalDate: "2028-03-31",
};
const emptyView = {
  outgoingActionsCount: 0,
  outstandingRefunds: [],
  priceWatches: [],
  proposedReminders: [],
  renewals: [],
  returnCutoffs: [],
  warranties: [],
};

it.effect(
  "gates all tracker operations before parsing or accessing storage",
  () =>
    Effect.gen(function* () {
      const operations = [
        [tracker, {}],
        [`${decisions}?asOf=${sentinel}`, {}],
        [items, json("POST", renewal)],
        [`${items}/${sentinel}/dates`, json("PATCH", {})],
        ...["observations", "snooze", "confirm-refund", "close"].map(
          (action) =>
            [`${items}/${sentinel}/${action}`, json("POST", {})] as const
        ),
      ] as const;
      yield* expectOwnerGate(open, "tracker", operations);
    })
);

it.effect(
  "presents manual date decisions separately and verifies refunds only with evidence",
  () =>
    Effect.gen(function* () {
      const { request, observedLogs } = yield* open(enabled);
      const view = (route: string) => readAfterRequest(route, request);
      expect(yield* read(yield* request(tracker), list)).toEqual([]);
      expect(yield* view(decisions)).toEqual(emptyView);
      yield* expectProblem(yield* request(at(sentinel)), 400, "invalid");
      yield* expectProblem(yield* request(at(asOf, sentinel)), 400, "invalid");
      yield* expectProblem(
        yield* request(
          items,
          json("POST", {
            ...renewal,
            owner: other,
            source: "approved_personal",
          })
        ),
        400,
        "invalid"
      );
      const response = yield* request(items, json("POST", renewal));
      expect(response.status).toBe(201);
      const renewed = yield* read(response, TrackerItem);
      yield* expectProblem(
        yield* request(items, json("POST", renewal)),
        409,
        "invalid"
      );
      yield* expectProblem(
        yield* request(
          `${items}/${renewed.id}/dates`,
          json("PATCH", { kind: "renewal", renewalDate: "2028-02-30" })
        ),
        400,
        "invalid"
      );
      const dated = yield* read(
        yield* request(
          `${items}/${renewed.id}/dates`,
          json("PATCH", {
            kind: "renewal",
            renewalDate: "2028-02-29",
            noticeDate: "2028-02-28",
          })
        ),
        TrackerItem
      );
      expect(dated).toMatchObject({
        id: renewed.id,
        revision: 1,
        details: { renewalDate: "2028-02-29" },
      });
      expect(yield* view(at("2028-02-29T12:00:00Z"))).toMatchObject({
        renewals: [
          expect.objectContaining({
            noticeDate: "2028-02-28",
            renewalDate: "2028-02-29",
          }),
        ],
        proposedReminders: [
          expect.objectContaining({
            reason: "renewal_due",
            outgoingAction: "none",
          }),
        ],
      });
      const add = (fields: Record<string, unknown>) =>
        request(items, json("POST", { ...common, ...fields })).pipe(
          Effect.flatMap((created) => read(created, TrackerItem))
        );
      const current = yield* add({ ...renewal, dedupeKey: "march" });
      const returns = yield* add({
        dedupeKey: "return",
        kind: "return_cutoff",
        returnCutoffDate: "2028-03-12",
      });
      const warranty = yield* add({ dedupeKey: "warranty", kind: "warranty" });
      const refund = yield* add({
        dedupeKey: "refund",
        kind: "refund",
        expectedByDate: "2028-03-10",
      });
      expect(yield* view(at(asOf, "America/New_York"))).toMatchObject({
        renewals: expect.arrayContaining([
          expect.objectContaining({ itemId: current.id, urgency: "upcoming" }),
        ]),
        returnCutoffs: [
          expect.objectContaining({ itemId: returns.id, urgency: "upcoming" }),
        ],
      });
      const utcView = yield* view(at());
      expect(utcView).toMatchObject({
        outgoingActionsCount: 0,
        outstandingRefunds: [
          expect.objectContaining({
            itemId: refund.id,
            refundVerification: "unverified",
            warnings: ["unverified_overdue"],
          }),
        ],
        proposedReminders: expect.arrayContaining([
          expect.objectContaining({
            itemId: current.id,
            reason: "renewal_notice",
            outgoingAction: "none",
          }),
        ]),
        returnCutoffs: [
          expect.objectContaining({ itemId: returns.id, urgency: "due" }),
        ],
        warranties: [
          expect.objectContaining({
            itemId: warranty.id,
            warnings: ["missing_warranty_expiry"],
            evidenceRefs: [evidenceRef],
            manualNextStep: expect.any(String),
          }),
        ],
      });
      const confirm = `${items}/${refund.id}/confirm-refund`;
      yield* expectProblem(
        yield* request(confirm, json("POST", {})),
        400,
        "invalid"
      );
      const confirmed = yield* read(
        yield* request(confirm, json("POST", { evidenceRef })),
        TrackerItem
      );
      expect(confirmed.refundConfirmation).toEqual(evidenceRef);
      expect(yield* view(at())).toMatchObject({ outstandingRefunds: [] });
      expect(observedLogs).not.toHaveBeenCalled();
    })
);

it.effect(
  "reopens the tracker snapshot and reproduces decisions without reading the desk file",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "desk.json");
      const settings = fileSettings(file);
      writeFileSync(file, sentinel);
      const before = yield* Effect.scoped(
        Effect.gen(function* () {
          const { request } = yield* open(settings);
          const item = yield* read(
            yield* request(items, json("POST", renewal)),
            TrackerItem
          );
          const view = yield* readAfterRequest(at(), request);
          return { item, view };
        })
      );
      const { request } = yield* open(settings);
      expect(existsSync(`${file}.tracker.json`)).toBe(true);
      expect(yield* read(yield* request(tracker), list)).toEqual([before.item]);
      expect(yield* readAfterRequest(at(), request)).toEqual(before.view);
    })
);

it.effect(
  "reports an unavailable tracker store when the snapshot parent is missing",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "missing", "desk.json");
      const { request } = yield* open(fileSettings(file));
      yield* expectProblem(yield* request(tracker), 503, "unavailable");
      yield* expectProblem(yield* request(decisions), 503, "unavailable");
    })
);

it.effect(
  "uses a dedicated tracker path override and redacts corrupt snapshots",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "tracker.json");
      writeFileSync(file, sentinel);
      const { request, observedLogs } = yield* open({
        ...fileSettings(""),
        CONSOLE_PERSONAL_TRACKER_STORE_PATH: file,
      });
      yield* expectProblem(yield* request(tracker), 503, "unavailable");
      expect(observedLogs).not.toHaveBeenCalled();
    })
);

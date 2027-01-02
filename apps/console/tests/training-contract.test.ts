// @effect-diagnostics asyncFunction:off
import { once } from "node:events";

import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { Postgres } from "@homelab/pg/postgres";
import { Effect } from "effect";
import { expect, it } from "vitest";

import {
  freshEvidence,
  readTrainingAggregate,
  reconciliationBlock,
} from "../server/src/training-aggregate.ts";
import { promotionBlock } from "../server/src/training-release.ts";
import { servingAdapter } from "../server/src/training-serving.ts";
import { publishTrainingRun } from "./support/training-run.ts";
import { syntheticServing } from "./support/training-serving.ts";

const at = 1_770_000_000_000;
// The fixture publisher writes through SQL, so the fake keeps the run it was
// handed and serves an edited copy back as the newest publication.
const unpublishedAfter: {
  readonly blocker: string | null;
  readonly superseded: boolean;
} = { blocker: null, superseded: false };
const readEdited = (
  edit: (published: string) => string,
  publication = unpublishedAfter
) => {
  let published = "";
  const fake = fakePostgres(({ parameters, text }) => {
    if (text.includes("AS superseded")) {
      return {
        _tag: "rows",
        // The driver reads results in binary: a boolean is one byte.
        columns: [{ name: "superseded", typeOid: 16 }, { name: "blocker" }],
        rows: [
          [publication.superseded ? "\u0001" : "\u0000", publication.blocker],
        ],
      };
    }
    if (text.includes("INSERT INTO model_reconciliation_runs")) {
      const data = parameters.at(-1);
      published = typeof data === "string" ? data : "";
      return { _tag: "rows", columns: [], rows: [] };
    }
    if (text.includes("FROM model_reconciliation_runs")) {
      return {
        _tag: "rows",
        columns: [{ name: "data" }],
        rows: [[edit(published)]],
      };
    }
    return {
      _tag: "rows",
      columns: [
        { name: "at" },
        { name: "status" },
        { name: "sourceId" },
        { name: "sourceScope" },
      ],
      rows: [],
    };
  });
  // slop: Vitest is the program entry point.
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* publishTrainingRun(at, at, 65);
      const { sql } = yield* Postgres;
      return yield* Effect.result(readTrainingAggregate(sql, at));
    }).pipe(Effect.provide(fakeLayer(fake)))
  );
};

it("reads the fixture run as promotable", async () => {
  const read = await readEdited((published) => published);
  expect(read._tag).toBe("Success");
  if (read._tag === "Success" && read.success.run) {
    expect(promotionBlock(read.success.run)).toBeUndefined();
  }
});

it.each([
  "duplicate-predictions",
  "invalid-metrics",
  "invalid-shadow-pairs",
  "missing-candidate-scores",
])(
  "shows a run blocked by %s as blocked evidence, not a failed read",
  async (reason) => {
    const read = await readEdited((published) =>
      published
        .replace('"blockReasons":[]', `"blockReasons":["${reason}"]`)
        .replace('"promotionEligible":true', '"promotionEligible":false')
    );
    expect(read._tag).toBe("Success");
    if (read._tag !== "Success" || !read.success.run) {
      return;
    }
    const { run } = read.success;
    expect(run.shadowComparison?.blockReasons).toEqual([reason]);
    expect(promotionBlock(run)).toBe(
      "The paired evaluation did not clear the release gates."
    );
  }
);

it("reads a candidate version that carries build metadata", async () => {
  const read = await readEdited((published) =>
    published.replaceAll('"mock-v2"', '"v2.0.0+build.7"')
  );
  expect(read._tag).toBe("Success");
  if (read._tag === "Success") {
    expect(read.success.run?.candidateVersion).toBe("v2.0.0+build.7");
    expect(read.success.run?.lineage.candidate?.modelVersion).toBe(
      "v2.0.0+build.7"
    );
  }
});

it.each([
  [
    "a block reason outside the factory vocabulary",
    '"blockReasons":[]',
    '"blockReasons":["made-up-reason"]',
  ],
  [
    "a run ID shaped like a mail identifier",
    '"runId":"test-run"',
    `"runId":"${"0123456789abcdef".repeat(2)}"`,
  ],
])("refuses %s", async (_name, from, to) => {
  const read = await readEdited((published) => {
    expect(published).toContain(from);
    return published.replace(from, to);
  });
  expect(read._tag).toBe("Failure");
});

it("reads a serving version that carries build metadata", async () => {
  const serving = syntheticServing();
  serving.version = "v1.2.3+build.7";
  const { server } = serving;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // slop: the test owns the synthetic Node listener and always closes it.
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      expect.fail("Synthetic serving listener unavailable");
    }
    const adapter = servingAdapter(
      new URL(`http://127.0.0.1:${address.port}/readyz`)
    );
    // slop: Vitest is the program entry point.
    expect(await Effect.runPromise(adapter.readHealth)).toBe("v1.2.3+build.7");
  } finally {
    server.close();
  }
});

it.each([
  {
    block: "failed",
    name: "a failure published after the run",
    publication: { blocker: "failed", superseded: false },
    status: "fresh",
  },
  {
    block: "pending",
    name: "an overlap skip published after the run",
    publication: { blocker: "skipped-overlap", superseded: false },
    status: "fresh",
  },
  {
    block: undefined,
    name: "a later publication with an older cutoff",
    publication: { blocker: null, superseded: true },
    status: "stale",
  },
])(
  "withholds release evidence after $name",
  async ({ block, publication, status }) => {
    const read = await readEdited((published) => published, publication);
    expect(read._tag).toBe("Success");
    if (read._tag !== "Success") {
      return;
    }
    const snapshot = read.success;
    expect(snapshot.freshness.status).toBe(status);
    expect(
      reconciliationBlock(snapshot.audit, snapshot.run, snapshot.publication)
    ).toBe(block);
    expect(freshEvidence(snapshot)).toBeNull();
  }
);

it("keeps release evidence when nothing was published after the run", async () => {
  const read = await readEdited((published) => published);
  expect(read._tag).toBe("Success");
  if (read._tag === "Success") {
    expect(freshEvidence(read.success)?.runId).toBe("test-run");
  }
});

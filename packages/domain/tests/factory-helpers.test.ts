import { it } from "@effect/vitest";
import { assert } from "vitest";

import {
  classifyChecksJson,
  factoryMarkerBody,
} from "../src/factory-helpers.ts";
import type { FactoryMarkerBodyInput } from "../src/factory-helpers.ts";

it("formats run marker bytes, including optional rows and final newline", () => {
  const cases: FactoryMarkerBodyInput[] = [
    {
      extraMarkdown: "## report\n\nraw | markdown",
      issue: 27,
      requestedBy: "octo",
      startedAt: "2026-09-05T00:00:00Z",
      status: "published",
      updatedAt: "2026-09-05T00:01:00Z",
      workerModel: "model-x",
      workflow: {
        image: "worker@sha256:abc",
        profile: "code-pr",
        version: "v2",
      },
    },
    {
      extraMarkdown: "",
      issue: 9,
      startedAt: "start",
      status: "running",
      workflow: { image: "image", profile: "security", version: "v1" },
    },
    {
      extraMarkdown: " leading\ntrailing ",
      issue: "41",
      requestedBy: "two\nlines",
      startedAt: "timestamp",
      status: "failed",
      updatedAt: " ",
      workerModel: " ",
      workflow: { image: "i", profile: "p", version: "v" },
    },
  ];

  const expected = [
    [
      "<!-- factory:run:27:2026-09-05T00:00:00Z -->",
      "## 🏭 Factory Run",
      "",
      "| | |",
      "|---|---|",
      "| Status | published |",
      "| Started | 2026-09-05T00:00:00Z |",
      "| Updated | 2026-09-05T00:01:00Z |",
      "| Requested by | octo |",
      "| Model | model-x |",
      "| Profile | code-pr |",
      "| Workflow | code-pr@v2 (worker@sha256:abc) |",
      "",
      "## report",
      "",
      "raw | markdown",
      "",
    ].join("\n"),
    [
      "<!-- factory:run:9:start -->",
      "## 🏭 Factory Run",
      "",
      "| | |",
      "|---|---|",
      "| Status | running |",
      "| Started | start |",
      "| Profile | security |",
      "| Workflow | security@v1 (image) |",
      "",
      "_Worker dispatched._",
      "",
    ].join("\n"),
    [
      "<!-- factory:run:41:timestamp -->",
      "## 🏭 Factory Run",
      "",
      "| | |",
      "|---|---|",
      "| Status | failed |",
      "| Started | timestamp |",
      "| Updated |   |",
      "| Requested by | two\nlines |",
      "| Model |   |",
      "| Profile | p |",
      "| Workflow | p@v (i) |",
      "",
      " leading\ntrailing ",
      "",
    ].join("\n"),
  ];

  for (const [index, input] of cases.entries()) {
    const actual = factoryMarkerBody(input);
    assert.equal(actual, expected[index]);
    assert.equal(actual.endsWith("\n"), true);
  }
});

it("preserves check classification precedence and malformed-input behavior", () => {
  const cases: [string, string][] = [
    ["", "pending"],
    ["not-json", "pending"],
    ["{}", "pending"],
    [
      '{"check_runs":[{"status":"in_progress"},{"conclusion":"timed_out"}]}',
      "red",
    ],
    ['{"check_runs":[{"conclusion":"cancelled"}]}', "red"],
    [
      '{"check_runs":[{"conclusion":"success"},{"status":"in_progress"}]}',
      "pending",
    ],
    [
      '{"check_runs":[{"conclusion":"success"},{"conclusion":"skipped"},{"conclusion":"neutral"}]}',
      "green",
    ],
    [
      '{"check_runs":[{"conclusion":"skipped"},{"conclusion":"skipped"}]}',
      "unknown",
    ],
    [
      '{"check_runs":[{"conclusion":"success"},{"conclusion":"startup_failure"}]}',
      "unknown",
    ],
    ['{"check_runs":null}', "pending"],
    ['{"check_runs":false}', "pending"],
    ['{"check_runs":[]}', "pending"],
    ['{"check_runs":[{"conclusion":"success"}]}', "green"],
    ['{"check_runs":[{"conclusion":"skipped"}]}', "unknown"],
    [
      '{"check_runs":[{"conclusion":"success"},{"conclusion":"neutral"}]}',
      "green",
    ],
    [
      '{"check_runs":[{"status":"queued"},{"conclusion":"startup_failure"}]}',
      "pending",
    ],
    [
      '{"check_runs":[{"conclusion":"startup_failure"},{"conclusion":"failure"}]}',
      "red",
    ],
    ['{"check_runs":[{"conclusion":"failure"},{"status":"queued"}]}', "red"],
    ['{"check_runs":[{"conclusion":"","status":"success"}]}', "pending"],
    ['{"check_runs":[{"conclusion":false,"status":"failure"}]}', "red"],
    [
      '{"check_runs":[{"conclusion":["success"],"status":"failure"}]}',
      "unknown",
    ],
    ['{"check_runs":[null]}', "pending"],
    ['{"check_runs":[false]}', "pending"],
    ['{"check_runs":[1]}', "pending"],
    ['{"check_runs":[[]]}', "pending"],
    ['{"check_runs":{"one":{"conclusion":"success"}}}', "green"],
    ['{"check_runs":"success"}', "pending"],
    ['{"check_runs":1}', "pending"],
  ];

  for (const [json, expected] of cases) {
    assert.equal(
      classifyChecksJson(json),
      expected,
      `TypeScript result for ${json}`
    );
  }
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { assert } from "vitest";

import {
  classifyChecksJson,
  factoryMarkerBody,
} from "../src/factory-helpers.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const factoryLibDir = `${root}/apps/factory/lib`;

const shell = (command, env) =>
  execFileSync("sh", ["-c", command], {
    encoding: "utf-8",
    env: { ...process.env, FACTORY_LIB_DIR: factoryLibDir, ...env },
  });

const shellClassify = (json) => {
  const output = shell(
    '. "$FACTORY_LIB_DIR/factory.sh"; printf \'%s\' "$CHECKS_JSON" | classify_checks',
    { CHECKS_JSON: json }
  );
  return output.endsWith("\n") ? output.slice(0, -1) : output;
};

const shellMarker = (input) =>
  shell(
    '. "$FACTORY_LIB_DIR/factory.sh"; . "$MARKER_SCRIPT"; factory_marker_body "$MARKER_STATUS" "$MARKER_EXTRA" "$MARKER_UPDATED"',
    {
      FACTORY_TRIGGERED_BY: input.requestedBy ?? "",
      MARKER_EXTRA: input.extraMarkdown ?? "",
      MARKER_SCRIPT: `${root}/apps/factory/orchestrator/marker.sh`,
      MARKER_STATUS: input.status,
      MARKER_UPDATED: input.updatedAt ?? "",
      NUM: String(input.issue),
      PROFILE: input.workflow.profile,
      RUN_TS: input.startedAt,
      WORKER_IMAGE: input.workflow.image,
      WORKER_MODEL: input.workerModel ?? "",
      WORKFLOW_VERSION: input.workflow.version,
    }
  );

it("matches marker.sh byte for byte, including optional rows and final newline", () => {
  const cases = [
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

  for (const input of cases) {
    const actual = factoryMarkerBody(input);
    assert.equal(actual, shellMarker(input));
    assert.equal(actual.endsWith("\n"), true);
  }
});

it("matches classify_checks jq precedence and malformed-input behavior", () => {
  const cases = [
    ["", "pending"],
    ["not-json", "pending"],
    ["{}", "pending"],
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
    assert.equal(
      shellClassify(json),
      expected,
      `shell fixture result for ${json}`
    );
    assert.equal(
      classifyChecksJson(json),
      shellClassify(json),
      `parity for ${json}`
    );
  }
});

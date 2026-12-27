import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";
import type { TestContext } from "vitest";

import { scriptPath } from "./cli-fixture.ts";

const setup = (t: TestContext) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gavin-voice-diff-"));
  t.onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  const baseline = (
    tag: string,
    timestamp?: string,
    judge = 4,
    ppl = 10,
    file = `baseline-${tag}.json`
  ) => {
    const target = path.join(dir, file);
    writeFileSync(
      target,
      JSON.stringify({
        judge: { ft: { blog: 4, email: judge, text: 4 } },
        perplexity: { ft: { blog: 10, email: 10, overall: 10, text: ppl } },
        tag,
        timestamp,
      })
    );
    return target;
  };
  const run = (args: string[], env?: NodeJS.ProcessEnv) =>
    spawnSync(
      process.execPath,
      [scriptPath("eval-diff"), "--results-dir", dir, ...args],
      {
        cwd: dir,
        encoding: "utf-8",
        env: {
          ...process.env,
          GAVIN_VOICE_BRIEFING_CMD: "",
          GAVIN_VOICE_BRIEFING_WEBHOOK_URL: "",
          ...env,
        },
        timeout: 5000,
      }
    );
  return { baseline, dir, run };
};

it("uses the latest primary baseline and flags judge drops and perplexity increases", (t) => {
  const { baseline, run } = setup(t);
  baseline("z-old", "2026-11-18T10:00:00");
  baseline("v5", "2026-11-19T10:00:00");
  baseline("v5-secondary", "2026-11-19T11:00:00");
  baseline("v6", "2026-11-20T10:00:00", 3.7, 10.12);
  const result = run(["--tag", "v6"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("v6 vs v5");
  expect(result.stdout).toContain("| judge | email | 4 | 3.7 | -0.3000 |");
  expect(result.stdout).toContain(
    "| perplexity | text | 10 | 10.12 | +0.1200 |"
  );
  expect(result.stdout).toContain(
    "| perplexity | overall | 10 | 10 | +0.0000 |"
  );
  expect(result.stdout).toContain(
    "**REGRESSION**\n- judge / email (-0.3000)\n- perplexity / text (+0.1200)"
  );
});

it("supports explicit paths, writes the summary, and gives the same text to the briefing command", (t) => {
  const { baseline, dir, run } = setup(t);
  const prior = baseline("prior");
  baseline("newer", "2026-11-19T10:00:00");
  const current = baseline("candidate", undefined, 4.2, 9.9, "current.json");
  const out = path.join(dir, "summary.md");
  const result = run(
    ["--current", current, "--baseline", prior, "--out", out],
    { GAVIN_VOICE_BRIEFING_CMD: "cat > briefing.md" }
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("candidate vs prior");
  expect(result.stdout).toContain("No regressions");
  expect(readFileSync(out, "utf-8")).toBe(result.stdout);
  expect(readFileSync(path.join(dir, "briefing.md"), "utf-8")).toBe(
    result.stdout
  );
});

it("breaks ties by filename and does not flag changes at the threshold", (t) => {
  const { baseline, run } = setup(t);
  baseline("prior-a", undefined, 5, 8);
  baseline("prior-b");
  const current = baseline("candidate", undefined, 3.9, 10.05, "current.json");
  baseline("candidate", "2026-11-19T10:00:00");
  const result = run(["--current", current]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("candidate vs prior-b");
  expect(result.stdout).toContain("No regressions");
});

it("reports a first run without comparison and fails clearly for unreadable inputs or delivery", (t) => {
  const { baseline, run } = setup(t);
  baseline("first");
  const result = run(["--tag", "first"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("first vs no prior baseline");
  expect(result.stdout).toContain("No comparable metrics");
  const missing = run(["--tag", "missing"]);
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("baseline-missing.json: NotFound");
  const delivery = run(["--tag", "first"], {
    GAVIN_VOICE_BRIEFING_CMD: "exit 7",
  });
  expect(delivery.status).not.toBe(0);
  expect(delivery.stderr).toContain("Briefing command exited with status 7");
});

it.for([
  { priorJudge: {}, currentJudge: {}, missing: "email, text, blog" },
  {
    priorJudge: { email: 4, text: 4, blog: 4 },
    currentJudge: { email: 4 },
    missing: "text, blog",
  },
])(
  "flags missing judge scores for $missing even when perplexity is clean",
  ({ priorJudge, currentJudge, missing }, t) => {
    const { dir, run } = setup(t);
    for (const [tag, judge] of [
      ["prior", priorJudge],
      ["candidate", currentJudge],
    ]) {
      writeFileSync(
        path.join(dir, `baseline-${tag}.json`),
        JSON.stringify({
          tag,
          judge: { ft: judge },
          perplexity: { ft: { email: 10, text: 10, blog: 10, overall: 10 } },
        })
      );
    }
    const result = run(["--tag", "candidate"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      `**INCOMPLETE:** missing judge scores for ${missing}`
    );
    expect(result.stdout).not.toContain("No regressions");
  }
);

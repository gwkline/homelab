import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, test } from "vitest";

import { auditCorpus } from "../scripts/leak-check.ts";
import { bundleScripts, scriptPath } from "./cli-fixture.ts";

const bundledScript = bundleScripts("extract-blog", "leak-check");

const { join } = path;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gavin-voice-test-"));
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

const run = (script: string) =>
  spawnSync(process.execPath, [script], {
    encoding: "utf-8",
    env: {
      ...process.env,
      GAVIN_VOICE_LOCAL: root,
      PERSONAL_SITE: join(root, "site"),
    },
  });

test.each([
  { entrypoint: "source", script: scriptPath },
  { entrypoint: "bundle", script: bundledScript },
])(
  "extracts posts then projects, sorting md before mdx and preserving JSONL bytes ($entrypoint)",
  ({ script }) => {
    const site = join(root, "site");
    mkdirSync(join(site, "posts"), { recursive: true });
    mkdirSync(join(site, "projects"));
    const body = "é".repeat(200);
    const longBody = "🙂".repeat(20_001);
    writeFileSync(join(site, "posts/z.md"), body);
    writeFileSync(join(site, "posts/a.mdx"), longBody);
    writeFileSync(
      join(site, "posts/b.md"),
      `---\r\ntitle: "'Café'"\r\npublishDate: 2026-01-01\r\n---\r\n${body}\r\n`
    );
    writeFileSync(join(site, "posts/short.md"), "🙂".repeat(199));
    writeFileSync(join(site, "posts/.draft.md"), body);
    writeFileSync(join(site, "projects/0.md"), body);

    const result = run(script("extract-blog"));
    const output = join(root, "corpus/blog_raw.jsonl");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`wrote 4 docs to ${output}\n`);
    expect(readFileSync(output, "utf-8")).toBe(
      [
        `{"file": "b.md", "kind": "post", "title": "Café", "date": "2026-01-01", "content": "${body}"}`,
        `{"file": "z.md", "kind": "post", "title": "z.md", "date": "", "content": "${body}"}`,
        `{"file": "a.mdx", "kind": "post", "title": "a.mdx", "date": "", "content": "${"🙂".repeat(20_000)}"}`,
        `{"file": "0.md", "kind": "project", "title": "0.md", "date": "", "content": "${body}"}`,
        "",
      ].join("\n")
    );
  }
);

const example = (user: string, assistant: string) =>
  JSON.stringify({
    messages: [
      { content: user, role: "user" },
      { content: assistant, role: "assistant" },
    ],
  }).replaceAll("\u0085", "\\u0085");

const primary = '{"channel":"text","real":"A\\tshort  reply"}\r\n';
const primarySha =
  "8f3da87547721c77841eb6864f34e288bb194cbb79620e3a13ee506d0f03b812";
const emailPrefix = `${"🙂".repeat(79)}X`;
const reportPath = () => join(root, "evals/leak-check-v4.json");

const writeAuditInputs = () => {
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "evals"));
  writeFileSync(
    join(root, "data/train.jsonl"),
    example("training", "something new")
  );
  writeFileSync(join(root, "data/valid.jsonl"), "");
  writeFileSync(join(root, "evals/holdout.jsonl"), primary);
  writeFileSync(
    join(root, "evals/holdout-secondary-v4.jsonl"),
    [
      JSON.stringify({
        channel: "email",
        prompt: 'email thread: "Fwd: Straße"',
        real: `${emailPrefix} remainder`,
      }),
      JSON.stringify({
        channel: "email",
        prompt: 'email with the subject: "A specific project"',
        real: "\u001C+",
      }),
    ].join("\n")
  );
};

test("checks the original CRLF bytes and passes when neither holdout overlaps", () => {
  writeAuditInputs();
  writeFileSync(join(root, "evals/holdout-secondary-v4.jsonl"), "");
  return Effect.runPromise(
    auditCorpus(root, primarySha).pipe(Effect.provide(NodeServices.layer))
  ).then((code) => {
    expect(code).toBe(0);
    expect(readFileSync(reportPath(), "utf-8")).toContain('"overall": "PASS"');
  });
});

test("returns exit 1 and counts all overlaps without printing corpus text", () => {
  writeAuditInputs();
  writeFileSync(
    join(root, "data/train.jsonl"),
    [
      example(
        `email thread: "Re: STRASSE"\n${emailPrefix}`,
        "\u001FA\u0085short\t reply "
      ),
      example(
        'email thread: "different"\nQuoted A SPECIFIC PROJECT',
        "\u001F+artifact"
      ),
    ].join("\n")
  );
  const result = run(bundledScript("leak-check"));
  const report: unknown = JSON.parse(readFileSync(reportPath(), "utf-8"));
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain("STRASSE");
  expect(report).toMatchObject({
    rows: { train: 2, valid: 0, primary_holdout: 1, secondary_holdout: 2 },
    checks: {
      primary_sha: { actual: primarySha, pass: false },
      primary_assistant_twin: { hits: 1, pass: false },
      primary_text_twin: { hits: 1, pass: false },
      primary_plus_artifacts_train: { hits: 1, pass: false },
      secondary_incoming_twin: { hits: 1, pass: false },
      secondary_subject_topic_twin: { hits: 2, pass: false },
      secondary_plus_artifacts_holdout: { hits: 1, pass: false },
    },
    overall: "FAIL",
  });
});

test("reports a missing secondary holdout and fails closed", () => {
  writeAuditInputs();
  rmSync(join(root, "evals/holdout-secondary-v4.jsonl"));
  const entry = join(root, "leak-check.ts");
  symlinkSync(scriptPath("leak-check"), entry);
  expect(run(entry).status).toBe(1);
  expect(readFileSync(reportPath(), "utf-8")).toContain(
    '"error": "secondary holdout missing"'
  );
});

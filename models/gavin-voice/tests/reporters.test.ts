import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";
import type { TestContext } from "vitest";

import { bundleScripts, scriptPath } from "./cli-fixture.ts";

const bundledScript = bundleScripts("scorecard", "render-pr-body");

const fixture = (name: string) => new URL(`fixtures/${name}`, import.meta.url);

const setup = (t: TestContext, entrypoint = bundledScript) => {
  const local = mkdtempSync(path.join(tmpdir(), "gavin-voice-reporters-"));
  t.onTestFinished(() => rmSync(local, { recursive: true, force: true }));
  const results = (tag: string, name: string) =>
    path.join(local, "evals", `results-${tag}`, name);
  for (const tag of ["v1", "v2", "sparse"]) {
    mkdirSync(results(tag, ""), { recursive: true });
    copyFileSync(fixture(`${tag}.json`), results(tag, "results.json"));
  }
  copyFileSync(fixture("generations.json"), results("v2", "generations.json"));
  const run = (script: "scorecard" | "render-pr-body", ...args: string[]) => {
    const entry = entrypoint(script);
    const result = spawnSync(process.execPath, [entry, ...args], {
      cwd: local,
      env: { ...process.env, GAVIN_VOICE_LOCAL: local },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };
  return { local, results, run };
};

// Goldens are the original Python reporters' Markdown bytes, including EOF newlines.
for (const { name, tag, args } of [
  { name: "default", tag: "v2", args: [] },
  {
    name: "shared-base",
    tag: "v2",
    args: [
      "--tag=v2",
      "--baseline=sparse",
      "--base-tag",
      "v1",
      "--bars",
      "text:4,email:none,blog:3.0",
    ],
  },
  { name: "sparse", tag: "sparse", args: ["--tag", "sparse"] },
]) {
  test(`scorecard: Python markdown parity (${name})`, (t) => {
    const { results, run } = setup(
      t,
      name === "default" ? scriptPath : bundledScript
    );
    const output = results(tag, "scorecard.md");
    const result = run("scorecard", ...args);
    const expected = readFileSync(fixture(`scorecard-${name}.txt`));
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(result.stderr, Buffer.alloc(0));
    assert.deepEqual(readFileSync(output), expected);
    assert.deepEqual(
      result.stdout,
      Buffer.concat([expected, Buffer.from(`\n\nwrote ${output}\n`)])
    );
    assert.doesNotMatch(result.stdout.toString(), /SYNTHETIC_PRIVATE_/u);
  });
}

test("PR body: Python markdown parity without private samples", (t) => {
  const { results, run } = setup(t, scriptPath);
  const output = results("v2", "pr body.md");
  const result = run("render-pr-body", results("v2", "results.json"), output);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(result.stderr, Buffer.alloc(0));
  assert.deepEqual(result.stdout, Buffer.from(`wrote ${output}\n`));
  const body = readFileSync(output);
  assert.deepEqual(body, readFileSync(fixture("pr-body.txt")));
  assert.doesNotMatch(body.toString(), /SYNTHETIC_PRIVATE_/u);
});

test("scorecard: unambiguous prefixes and repeated options use the last value", (t) => {
  const { results, run } = setup(t);
  const output = results("v2", "scorecard.md");
  const result = run(
    "scorecard",
    "--tag=missing",
    "--ta",
    "v2",
    "--baseline",
    "missing",
    "--basel=sparse",
    "--base-tag",
    "missing",
    "--base-t",
    "v1",
    "--bars=invalid",
    "--bar=text:4,email:none,blog:3.0"
  );
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(
    readFileSync(output),
    readFileSync(fixture("scorecard-shared-base.txt"))
  );
});

test("PR body: paths that look like options remain positional", (t) => {
  const { local, run } = setup(t);
  copyFileSync(fixture("v2.json"), path.join(local, "--ta"));
  const result = run("render-pr-body", "--ta", "--ta.md", "ignored");
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(result.stdout, Buffer.from("wrote --ta.md\n"));
  assert.deepEqual(
    readFileSync(path.join(local, "--ta.md")),
    readFileSync(fixture("pr-body.txt"))
  );
});

test("scorecard: missing required data, invalid usage and malformed optional data fail without a report", (t) => {
  const { results, run } = setup(t);
  const generations = results("v2", "generations.json");
  writeFileSync(generations, '{"ft": SYNTHETIC_PRIVATE_SAMPLE}');
  for (const [args, status, error] of [
    [
      ["--baseline", "missing"],
      1,
      /Cannot read .*results-missing\/results.json: NotFound/u,
    ],
    [["--bars", "bad"], 1, /Invalid --bars/u],
    [["--tag"], 2, /tag/u],
    [
      ["--base=sparse"],
      2,
      /Ambiguous option: --base could match --base-tag, --baseline/u,
    ],
    [[], 1, /Invalid JSON in .*generations.json/u],
  ] as const) {
    const result = run("scorecard", ...args);
    assert.equal(result.status, status, result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.alloc(0));
    assert.match(result.stderr.toString(), error);
    assert.doesNotMatch(result.stderr.toString(), /SYNTHETIC_PRIVATE_/u);
    assert.equal(existsSync(results("v2", "scorecard.md")), false);
  }
});

test("PR body: missing aggregate data and invalid usage fail without a report", (t) => {
  const { local, results, run } = setup(t);
  const output = path.join(local, "pr-body.md");
  for (const [args, error] of [
    [[results("sparse", "results.json"), output], /overall perplexity/u],
    [
      [path.join(local, "missing.json"), output],
      /Cannot read .*missing.json: NotFound/u,
    ],
    [[], /Usage: render-pr-body.ts/u],
  ] as const) {
    const result = run("render-pr-body", ...args);
    assert.equal(result.status, 1, result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.alloc(0));
    assert.match(result.stderr.toString(), error);
    assert.equal(existsSync(output), false);
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";

import { publishReport } from "../src/publish.ts";

const historyCLI = fileURLToPath(new URL("../src/history.ts", import.meta.url));
const publishCLI = fileURLToPath(new URL("../src/publish.ts", import.meta.url));
const sample = {
  format: 1,
  observed_at: 100,
  findings: ["ready"],
  media: { available_bytes: 25, capacity_bytes: 100 },
};
const encode = (value: unknown) => JSON.stringify(value);
const decode = (value: string) => JSON.parse(value);

const testReport = (
  name: string,
  run: (t: TestContext) => Effect.Effect<void, unknown>
) => test(name, (t) => Effect.runPromise(run(t)));

const fixture = (t: TestContext) => {
  const root = mkdtempSync(path.join(tmpdir(), "photos-publish-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "private");
  const output = path.join(root, "export");
  mkdirSync(output, { mode: 0o750 });
  writeFileSync(source, "", { mode: 0o600 });
  const writeSource = (data: unknown) => writeFileSync(source, encode(data));
  const publishDisk = (now: number, from?: string, to?: string) =>
    publishReport("disk", from ?? source, to ?? output, now);
  const publishRecovery = (now: number) =>
    publishReport("recovery", source, output, now);
  const invoke = (kind: string) =>
    spawnSync(process.execPath, [publishCLI, kind, source, output], {
      encoding: "utf-8",
    });
  return {
    disk: path.join(output, "disk.json"),
    recovery: path.join(output, "recovery.json"),
    root,
    source,
    output,
    writeSource,
    publishDisk,
    publishRecovery,
    invoke,
  };
};

testReport(
  "publishes the disk field allowlist and replaces the file atomically",
  Effect.fnUntraced(function* checkDiskReport(t: TestContext) {
    const { disk, output, writeSource, publishDisk } = fixture(t);
    writeSource({
      ...sample,
      path: "private",
      media: { ...sample.media, label: "private" },
    });
    yield* publishDisk(400);
    assert.equal(readFileSync(disk, "utf-8"), encode(sample));
    assert.equal(statSync(disk).mode % 0o1000, 0o640);
    assert.equal(statSync(disk).gid, statSync(output).gid);
    const previous = openSync(disk, "r");
    try {
      const failed = {
        ...sample,
        observed_at: 500,
        findings: ["unverified"],
        media: null,
      };
      writeSource(failed);
      yield* publishDisk(500);
      assert.equal(readFileSync(previous, "utf-8"), encode(sample));
      assert.equal(readFileSync(disk, "utf-8"), encode(failed));
    } finally {
      closeSync(previous);
    }
    assert.deepEqual(readdirSync(output), ["disk.json"]);
  })
);

testReport(
  "keeps an old disk report on invalid source data",
  Effect.fnUntraced(function* checkInvalidDisk(t: TestContext) {
    const { disk, source, writeSource, publishDisk } = fixture(t);
    writeFileSync(disk, "old");
    for (const invalid of [
      { ...sample, observed_at: 101 },
      { ...sample, findings: ["private"] },
      { ...sample, media: null },
      { ...sample, findings: ["pressure"] },
      { ...sample, media: { available_bytes: false, capacity_bytes: 1 } },
      { ...sample, private: "x".repeat(1024) },
    ]) {
      writeSource(invalid);
      yield* Effect.flip(publishDisk(100));
    }
    writeFileSync(source, encode(sample).replace('"format":1', '"format":1.0'));
    yield* Effect.flip(publishDisk(100));
    assert.equal(readFileSync(disk, "utf-8"), "old");
  })
);

testReport(
  "retains exact byte counts and the strict 25% pressure boundary",
  Effect.fnUntraced(function* checkByteCounts(t: TestContext) {
    const { disk, source, publishDisk } = fixture(t);
    const report = encode(sample)
      .replace('"available_bytes":25', '"available_bytes":9007199254740993')
      .replace('"capacity_bytes":100', '"capacity_bytes":36028797018963972');
    writeFileSync(source, report);
    yield* publishDisk(100);
    assert.equal(readFileSync(disk, "utf-8"), report);
    writeFileSync(
      source,
      report.replace("36028797018963972", "36028797018963973")
    );
    yield* Effect.flip(publishDisk(100));
    assert.equal(readFileSync(disk, "utf-8"), report);
  })
);

testReport(
  "exports only the recovery summary and leaves it in place when unavailable",
  Effect.fnUntraced(function* checkRecovery(t: TestContext) {
    const { source, output, recovery, publishRecovery, invoke } = fixture(t);
    rmSync(source);
    const command = (...args: string[]) => {
      const result = spawnSync(
        process.execPath,
        [historyCLI, source, ...args],
        {
          encoding: "utf-8",
        }
      );
      assert.equal(result.status, 0, result.stderr);
    };
    command("init");
    command("backup", "local", "--finished", "50", "--failed");
    yield* publishRecovery(100);
    assert.deepEqual(readdirSync(output), ["recovery.json"]);
    const encoded = readFileSync(recovery, "utf-8");
    assert.doesNotMatch(encoded, /private/u);
    const summary = decode(encoded);
    assert.equal(summary.observed_at, 100);
    assert.equal(summary.local.backup.recent[0].passed, false);
    assert.equal(statSync(recovery).mode % 0o1000, 0o640);

    rmSync(source);
    const missing = invoke("recovery");
    writeFileSync(source, "private data", { mode: 0o600 });
    const corrupt = invoke("recovery");
    for (const result of [missing, corrupt]) {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "Photos report unavailable\n");
    }
    assert.equal(readFileSync(recovery, "utf-8"), encoded);
  })
);

testReport(
  "rejects unsafe sources and export directories",
  Effect.fnUntraced(function* checkUnsafePaths(t: TestContext) {
    const { disk, source, root, output, recovery, writeSource, publishDisk } =
      fixture(t);
    writeSource(sample);
    const link = path.join(root, "link");
    symlinkSync(source, link);
    yield* Effect.flip(publishDisk(100, link));
    yield* Effect.flip(publishDisk(100, source, root));
    writeFileSync(recovery, "");
    yield* Effect.flip(publishDisk(100));
    rmSync(recovery);
    symlinkSync(source, disk);
    yield* Effect.flip(publishDisk(100));
    rmSync(disk);
    chmodSync(output, 0o755);
    yield* Effect.flip(publishDisk(100));
  })
);

test("publish CLI is quiet on success and distinguishes usage errors", (t) => {
  const { invoke, writeSource } = fixture(t);
  writeSource(sample);
  const success = invoke("disk");
  assert.equal(success.status, 0);
  assert.equal(success.stdout, "");
  assert.equal(success.stderr, "");
  const invalid = invoke("private");
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /^usage:/u);
  assert.doesNotMatch(invalid.stderr, /private/u);
  assert.equal(invoke("--help").status, 0);
});

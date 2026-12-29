import assert from "node:assert/strict";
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

import { it, onTestFinished } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { HistoryLedger, HistoryLedgerLive } from "../src/history.ts";
import { publishReport, ReportFiles, ReportFilesLive } from "../src/publish.ts";
import { ReportUnavailable } from "../src/report-command.ts";
import { invokeFixtureCli } from "./fixtures.ts";

const sample = {
  format: 1,
  observed_at: 100,
  findings: ["ready"],
  media: { available_bytes: 25, capacity_bytes: 100 },
};
const encode = (value: unknown) => JSON.stringify(value);
const decode = (value: string) => JSON.parse(value);

it.effect(
  "validates and encodes before asking the filesystem to replace a report",
  () =>
    Effect.gen(function* checkPublishedPayload() {
      const source = "/private";
      const directory = "/export";
      const replaced: unknown[] = [];
      const bytes = new TextEncoder();
      let payload = bytes.encode(encode({ ...sample, label: "private" }));
      let readable = true;
      const files = Layer.succeed(ReportFiles, {
        exportGroup: (from, to) =>
          Effect.sync(() => {
            assert.equal(from, source);
            assert.equal(to, directory);
            return 123;
          }),
        readDisk: (from) =>
          Effect.suspend(() => {
            assert.equal(from, source);
            return readable
              ? Effect.succeed(payload)
              : Effect.fail(new ReportUnavailable());
          }),
        replace: (target, name, group, encoded) =>
          Effect.sync(() => {
            replaced.push([target, name, group, encoded]);
          }),
      });
      const ledger = Layer.succeed(HistoryLedger, {
        append: () => Effect.die("unexpected append"),
        initialize: () => Effect.die("unexpected initialization"),
        read: () => Effect.die("unexpected history read"),
      });
      const publish = publishReport("disk", source, directory, 100).pipe(
        Effect.provide([files, ledger])
      );
      yield* publish;
      assert.deepEqual(replaced, [
        [directory, "disk.json", 123, encode(sample)],
      ]);
      for (const invalid of [
        "",
        encode({ ...sample, findings: [] }),
        encode({ ...sample, observed_at: 101 }),
      ]) {
        payload = bytes.encode(invalid);
        assert.ok((yield* Effect.flip(publish)) instanceof ReportUnavailable);
      }
      readable = false;
      assert.ok((yield* Effect.flip(publish)) instanceof ReportUnavailable);
      assert.equal(replaced.length, 1);
    })
);

const fixture = () => {
  const root = mkdtempSync(path.join(tmpdir(), "photos-publish-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "private");
  const output = path.join(root, "export");
  mkdirSync(output, { mode: 0o750 });
  writeFileSync(source, "", { mode: 0o600 });
  const writeSource = (data: unknown) => writeFileSync(source, encode(data));
  const publishDisk = (now: number, from?: string, to?: string) =>
    publishReport("disk", from ?? source, to ?? output, now).pipe(
      Effect.provide([HistoryLedgerLive, ReportFilesLive])
    );
  const publishRecovery = (now: number) =>
    publishReport("recovery", source, output, now).pipe(
      Effect.provide([HistoryLedgerLive, ReportFilesLive])
    );
  const invoke = (kind: string) =>
    invokeFixtureCli("publish", kind, source, output);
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

it.effect(
  "publishes the disk field allowlist and replaces the file atomically",
  Effect.fnUntraced(function* checkDiskReport() {
    const { disk, output, writeSource, publishDisk } = fixture();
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

it.effect(
  "keeps an old disk report on invalid source data",
  Effect.fnUntraced(function* checkInvalidDisk() {
    const { disk, source, writeSource, publishDisk } = fixture();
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

it.effect(
  "retains exact byte counts and the strict 25% pressure boundary",
  Effect.fnUntraced(function* checkByteCounts() {
    const { disk, source, publishDisk } = fixture();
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

it.effect(
  "exports only the recovery summary and leaves it in place when unavailable",
  Effect.fnUntraced(function* checkRecovery() {
    const { source, output, recovery, publishRecovery, invoke } = fixture();
    rmSync(source);
    const command = (...args: string[]) => {
      const result = invokeFixtureCli("history", source, ...args);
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

it.effect(
  "rejects unsafe sources and export directories",
  Effect.fnUntraced(function* checkUnsafePaths() {
    const { disk, source, root, output, recovery, writeSource, publishDisk } =
      fixture();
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

it("publish CLI is quiet on success and distinguishes usage errors", () => {
  const { invoke, writeSource } = fixture();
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
  const help = invokeFixtureCli("publish", "-hh", "--help", "ignored");
  assert.equal(help.status, 0);
  assert.equal(
    help.stdout,
    "usage: publish.ts {disk,recovery} SOURCE DIRECTORY\n"
  );
  assert.equal(help.stderr, "");
  for (const args of [
    ["--help", "--private"],
    ["--help=false"],
    ["--", "--help"],
    ["disk", "-10", "private"],
  ]) {
    const result = invokeFixtureCli("publish", ...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.equal(
      result.stderr,
      "usage: publish.ts {disk,recovery} SOURCE DIRECTORY\nerror: invalid arguments\n"
    );
  }
});

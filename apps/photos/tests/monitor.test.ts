// @effect-diagnostics asyncFunction:off
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import {
  Notification,
  notify,
  REMINDER_SECONDS,
  report,
  ReportingError,
  runMonitor,
  observe,
} from "../src/monitor.ts";
import { DiskProbeError, HostDisk } from "../src/storage.ts";

const expected = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const topic = "x".repeat(32);

const stateFixture = async (t: TestContext) => {
  const directory = await mkdtemp(nodePath.join(tmpdir(), "photos-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const credential = nodePath.join(directory, "notify-url");
  await writeFile(credential, `https://ntfy.sh/${topic}\n`, { mode: 0o600 });
  return {
    directory,
    credential,
    snapshot: nodePath.join(directory, "disk.json"),
    receipt: nodePath.join(directory, "last.json"),
  };
};

const diskFixture = () => {
  const fixture = {
    rootAvailable: 10n,
    mediaAvailable: 25n,
    readOnly: false,
    uuid: expected,
    failMedia: false,
  };
  const disk = HostDisk.of({
    mountKind: () =>
      fixture.failMedia
        ? Effect.fail(new DiskProbeError())
        : Effect.succeed("dedicated"),
    mountInfo: (path) =>
      Effect.succeed({
        uuid: fixture.uuid,
        readOnly: path !== "/" && fixture.readOnly,
      }),
    space: (path) =>
      Effect.succeed({
        available:
          path === "/" ? fixture.rootAvailable : fixture.mediaAvailable,
        blocks: 100n,
        blockSize: 1n,
      }),
  });
  return { fixture, disk };
};

test("monitor checks independent root and media thresholds and withholds unverified measurements", async () => {
  const { disk, fixture } = diskFixture();
  const check = () =>
    Effect.runPromise(
      observe("/private", expected).pipe(Effect.provideService(HostDisk, disk))
    );
  assert.deepEqual(await check(), {
    findings: ["ready"],
    volume: { available_bytes: 25n, capacity_bytes: 100n },
  });
  fixture.rootAvailable = 9n;
  fixture.mediaAvailable = 24n;
  assert.deepEqual(await check(), {
    findings: ["pressure", "root"],
    volume: { available_bytes: 24n, capacity_bytes: 100n },
  });
  fixture.readOnly = true;
  assert.deepEqual(await check(), {
    findings: ["root", "unverified"],
    volume: null,
  });
  fixture.readOnly = false;
  fixture.uuid = "other";
  assert.deepEqual(await check(), {
    findings: ["root", "unverified"],
    volume: null,
  });
  fixture.failMedia = true;
  assert.deepEqual(await check(), {
    findings: ["root", "unverified"],
    volume: null,
  });
});

test("notification sends transitions, six-hour reminders and recovery and accepts a Python receipt", async (t) => {
  const { directory, credential, receipt } = await stateFixture(t);
  const sent: string[] = [];
  await writeFile(receipt, '{"findings": ["ready"], "sent": 0}');
  for (const [now, finding, count] of [
    [90_000, "ready", 0],
    [90_001, "pressure", 1],
    [90_002, "pressure", 1],
    [90_001 + REMINDER_SECONDS, "pressure", 2],
    [120_000, "unverified", 3],
    [120_001, "ready", 4],
  ] as const) {
    await Effect.runPromise(
      report(directory, credential, [finding], now).pipe(
        Effect.provideService(Notification, {
          send: (_host, _path, body) =>
            Effect.sync(() => {
              sent.push(body);
              return 200;
            }),
        }),
        Effect.provide(NodeServices.layer)
      )
    );
    assert.equal(sent.length, count);
  }
  assert.deepEqual(JSON.parse(await readFile(receipt, "utf-8")), {
    findings: ["ready"],
    sent: 120_001,
  });
});

test("failed delivery leaves the receipt untouched and retries on the next check", async (t) => {
  const { directory, credential, receipt } = await stateFixture(t);
  let attempts = 0;
  const check = (now: number) =>
    Effect.runPromise(
      report(directory, credential, ["pressure"], now).pipe(
        Effect.provideService(Notification, {
          send: () => {
            attempts += 1;
            return attempts === 1
              ? Effect.fail(new ReportingError())
              : Effect.succeed(200);
          },
        }),
        Effect.provide(NodeServices.layer)
      )
    );
  await assert.rejects(check(30));
  await assert.rejects(stat(receipt), { code: "ENOENT" });
  await check(31);
  assert.equal(attempts, 2);
});

test("notification pins the endpoint, rejects invalid credentials and does not accept redirects", async (t) => {
  const { credential } = await stateFixture(t);
  const calls: string[][] = [];
  const check = () =>
    Effect.runPromise(
      notify(credential, ["root"]).pipe(
        Effect.provideService(Notification, {
          send: (host, path, body) =>
            Effect.sync(() => {
              calls.push([host, path, body]);
              return 302;
            }),
        }),
        Effect.provide(NodeServices.layer)
      )
    );
  for (const invalid of [
    "http://ntfy.sh/invalid",
    `https://ntfy.sh.example.org/${topic}`,
    `https://ntfy.sh/${topic}?redirect=1`,
  ]) {
    await writeFile(credential, invalid);
    await assert.rejects(check());
  }
  assert.deepEqual(calls, []);
  await writeFile(credential, `https://ntfy.sh/${topic}`);
  await assert.rejects(check());
  assert.deepEqual(calls, [
    [
      "ntfy.sh",
      `/${topic}`,
      "System disk has less than 10% available. Check host storage.",
    ],
  ]);
});

test("snapshot replacement is private, atomic and independent of alert delivery", async (t) => {
  const { directory, snapshot } = await stateFixture(t);
  const { disk, fixture } = diskFixture();
  const output: unknown[] = [];
  let attempts = 0;
  let failDelivery = false;
  const monitor = (now: number) =>
    Effect.runPromise(
      TestClock.setTime(now * 1000).pipe(
        Effect.andThen(
          runMonitor(
            {
              CREDENTIALS_DIRECTORY: directory,
              STATE_DIRECTORY: directory,
              MEDIA_UUID: expected,
              MEDIA_MOUNT: "/private",
            },
            false
          )
        ),
        Effect.provideService(HostDisk, disk),
        Effect.provideService(Notification, {
          send: () =>
            Effect.suspend(() => {
              attempts += 1;
              return failDelivery
                ? Effect.fail(new ReportingError())
                : Effect.succeed(200);
            }),
        }),
        Effect.provideService(Console.Console, {
          ...console,
          log: (...args: readonly unknown[]) => {
            output.push(...args);
          },
          error: (...args: readonly unknown[]) => {
            output.push(...args);
          },
        }),
        Effect.provide(Layer.mergeAll(TestClock.layer(), NodeServices.layer))
      )
    );
  const ready = {
    format: 1,
    observed_at: 100,
    findings: ["ready"],
    media: { available_bytes: 25, capacity_bytes: 100 },
  };
  assert.equal(await monitor(100), 0);
  assert.equal((await stat(snapshot)).mode % 0o1000, 0o600);
  const previous = await open(snapshot, "r");
  try {
    assert.equal(await monitor(400), 0);
    assert.deepEqual(JSON.parse(await previous.readFile("utf-8")), ready);
    assert.deepEqual(JSON.parse(await readFile(snapshot, "utf-8")), {
      ...ready,
      observed_at: 400,
    });
  } finally {
    await previous.close();
  }
  assert.equal(attempts, 1);
  fixture.uuid = "wrong";
  failDelivery = true;
  assert.equal(await monitor(700), 2);
  assert.deepEqual(JSON.parse(await readFile(snapshot, "utf-8")), {
    format: 1,
    observed_at: 700,
    findings: ["unverified"],
    media: null,
  });
  failDelivery = false;
  await rename(snapshot, nodePath.join(directory, "old.json"));
  await mkdir(snapshot);
  assert.equal(await monitor(701), 2);
  assert.equal(attempts, 3);
  assert.deepEqual(
    (await readdir(directory)).filter((name) => name.startsWith(".photos-")),
    []
  );
  assert.doesNotMatch(output.join("\n"), /private|bytes|aaaaaaaa|ntfy\.sh/u);
});

test(
  "bundled monitor writes a private snapshot and sanitizes a credential failure unprivileged",
  {
    skip: process.platform !== "linux" || process.getuid?.() === 0,
  },
  async (t) => {
    const { directory, credential, snapshot, receipt } = await stateFixture(t);
    await writeFile(credential, "https://invalid.example/private-target");
    const cli = fileURLToPath(new URL("../dist/monitor.mjs", import.meta.url));
    const check = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], {
        encoding: "utf-8",
        env: {
          PATH: process.env.PATH,
          STATE_DIRECTORY: directory,
          CREDENTIALS_DIRECTORY: directory,
          MEDIA_MOUNT: "/private",
        },
      });
    const failed = check();
    assert.equal(failed.status, 2);
    assert.equal(failed.stderr.trim(), "Disk monitor reporting failed");
    assert.equal(failed.stdout.trim(), '{"disk_status":["unverified"]}');
    assert.equal((await stat(snapshot)).mode % 0o1000, 0o600);
    const data = await readFile(snapshot, "utf-8");
    assert.match(
      data,
      /^\{"format":1,"observed_at":[0-9]+,"findings":\["unverified"\],"media":null\}$/u
    );
    assert.equal(
      check("--test").stderr.trim(),
      "Disk monitor reporting failed"
    );
    assert.equal(await readFile(snapshot, "utf-8"), data);
    await writeFile(
      receipt,
      `{"findings": ["unverified"], "sent": ${Math.floor(Date.now() / 1000)}}`
    );
    const deduplicated = check();
    assert.equal(deduplicated.status, 1, deduplicated.stderr);
    assert.equal(deduplicated.stderr, "");
  }
);

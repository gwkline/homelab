import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it, onTestFinished } from "@effect/vitest";
import { ConfigProvider, Console, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
  monitorConfigLayer,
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
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

const stateFixture = () => {
  const directory = mkdtempSync(nodePath.join(tmpdir(), "photos-test-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const credential = nodePath.join(directory, "notify-url");
  writeFileSync(credential, `https://ntfy.sh/${topic}\n`, { mode: 0o600 });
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

it.effect(
  "monitor checks independent root and media thresholds and withholds unverified measurements",
  () =>
    Effect.gen(function* checkThresholds() {
      const { disk, fixture } = diskFixture();
      const check = () =>
        observe("/private", expected).pipe(
          Effect.provideService(HostDisk, disk)
        );
      assert.deepEqual(yield* check(), {
        findings: ["ready"],
        volume: { available_bytes: 25n, capacity_bytes: 100n },
      });
      fixture.rootAvailable = 9n;
      fixture.mediaAvailable = 24n;
      assert.deepEqual(yield* check(), {
        findings: ["pressure", "root"],
        volume: { available_bytes: 24n, capacity_bytes: 100n },
      });
      fixture.readOnly = true;
      assert.deepEqual(yield* check(), {
        findings: ["root", "unverified"],
        volume: null,
      });
      fixture.readOnly = false;
      fixture.uuid = "other";
      assert.deepEqual(yield* check(), {
        findings: ["root", "unverified"],
        volume: null,
      });
      fixture.failMedia = true;
      assert.deepEqual(yield* check(), {
        findings: ["root", "unverified"],
        volume: null,
      });
    })
);

it.effect(
  "notification sends transitions, six-hour reminders and recovery and accepts a Python receipt",
  () =>
    Effect.gen(function* checkTransitions() {
      const { directory, credential, receipt } = stateFixture();
      const sent: string[] = [];
      writeFileSync(receipt, '{"findings": ["ready"], "sent": 0}');
      for (const [now, finding, count] of [
        [90_000, "ready", 0],
        [90_001, "pressure", 1],
        [90_002, "pressure", 1],
        [90_001 + REMINDER_SECONDS, "pressure", 2],
        [120_000, "unverified", 3],
        [120_001, "ready", 4],
      ] as const) {
        yield* report(directory, credential, [finding], now).pipe(
          Effect.provideService(Notification, {
            send: (_host, _path, body) =>
              Effect.sync(() => {
                sent.push(body);
                return 200;
              }),
          }),
          Effect.provide(NodeServices.layer)
        );
        assert.equal(sent.length, count);
      }
      assert.deepEqual(decodeJson(readFileSync(receipt, "utf-8")), {
        findings: ["ready"],
        sent: 120_001,
      });
    })
);

it.effect(
  "failed delivery leaves the receipt untouched and retries on the next check",
  () =>
    Effect.gen(function* checkRetry() {
      const { directory, credential, receipt } = stateFixture();
      let attempts = 0;
      const check = (now: number) =>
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
        );
      yield* Effect.flip(check(30));
      assert.throws(() => statSync(receipt), { code: "ENOENT" });
      yield* check(31);
      assert.equal(attempts, 2);
    })
);

it.effect(
  "notification pins the endpoint, rejects invalid credentials and does not accept redirects",
  () =>
    Effect.gen(function* checkEndpoint() {
      const { credential } = stateFixture();
      const calls: string[][] = [];
      const check = () =>
        notify(credential, ["root"]).pipe(
          Effect.provideService(Notification, {
            send: (host, path, body) =>
              Effect.sync(() => {
                calls.push([host, path, body]);
                return 302;
              }),
          }),
          Effect.provide(NodeServices.layer)
        );
      for (const invalid of [
        "http://ntfy.sh/invalid",
        `https://ntfy.sh.example.org/${topic}`,
        `https://ntfy.sh/${topic}?redirect=1`,
      ]) {
        writeFileSync(credential, invalid);
        yield* Effect.flip(check());
      }
      assert.deepEqual(calls, []);
      writeFileSync(credential, `https://ntfy.sh/${topic}`);
      yield* Effect.flip(check());
      assert.deepEqual(calls, [
        [
          "ntfy.sh",
          `/${topic}`,
          "System disk has less than 10% available. Check host storage.",
        ],
      ]);
    })
);

it.effect(
  "snapshot replacement is private, atomic and independent of alert delivery",
  () =>
    Effect.gen(function* checkSnapshot() {
      const { directory, snapshot } = stateFixture();
      const { disk, fixture } = diskFixture();
      const output: unknown[] = [];
      let attempts = 0;
      let failDelivery = false;
      const monitor = (now: number) =>
        TestClock.setTime(now * 1000).pipe(
          Effect.andThen(runMonitor(false)),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                CREDENTIALS_DIRECTORY: directory,
                STATE_DIRECTORY: directory,
                MEDIA_UUID: expected,
                MEDIA_MOUNT: "/private",
              })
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
          Effect.provide(NodeServices.layer)
        );
      const ready = {
        format: 1,
        observed_at: 100,
        findings: ["ready"],
        media: { available_bytes: 25, capacity_bytes: 100 },
      };
      assert.equal(yield* monitor(100), 0);
      assert.equal(statSync(snapshot).mode % 0o1000, 0o600);
      const previous = openSync(snapshot, "r");
      try {
        assert.equal(yield* monitor(400), 0);
        assert.deepEqual(decodeJson(readFileSync(previous, "utf-8")), ready);
        assert.deepEqual(decodeJson(readFileSync(snapshot, "utf-8")), {
          ...ready,
          observed_at: 400,
        });
      } finally {
        closeSync(previous);
      }
      assert.equal(attempts, 1);
      fixture.uuid = "wrong";
      failDelivery = true;
      assert.equal(yield* monitor(700), 2);
      assert.deepEqual(decodeJson(readFileSync(snapshot, "utf-8")), {
        format: 1,
        observed_at: 700,
        findings: ["unverified"],
        media: null,
      });
      failDelivery = false;
      renameSync(snapshot, nodePath.join(directory, "old.json"));
      mkdirSync(snapshot);
      assert.equal(yield* monitor(701), 2);
      assert.equal(attempts, 3);
      assert.deepEqual(
        readdirSync(directory).filter((name) => name.startsWith(".photos-")),
        []
      );
      assert.doesNotMatch(
        output.join("\n"),
        /private|bytes|aaaaaaaa|ntfy\.sh/u
      );
    })
);

it.effect("a blank media mount still reports low root space", () =>
  Effect.gen(function* checkBlankMount() {
    const { directory, snapshot } = stateFixture();
    const { disk, fixture } = diskFixture();
    fixture.rootAvailable = 9n;
    const sent: string[] = [];
    const output: unknown[] = [];
    yield* TestClock.setTime(1000);
    const code = yield* runMonitor(false).pipe(
      Effect.provide(
        monitorConfigLayer({
          CREDENTIALS_DIRECTORY: directory,
          MEDIA_MOUNT: "",
          MEDIA_UUID: expected,
          STATE_DIRECTORY: directory,
        })
      ),
      Effect.provideService(HostDisk, {
        ...disk,
        mountKind: (mount) => {
          assert.equal(mount, "");
          return Effect.succeed("invalid_mount");
        },
      }),
      Effect.provideService(Notification, {
        send: (_host, _path, body) =>
          Effect.sync(() => {
            sent.push(body);
            return 200;
          }),
      }),
      Effect.provideService(Console.Console, {
        ...console,
        log: (...args: readonly unknown[]) => {
          output.push(...args);
        },
      }),
      Effect.provide(NodeServices.layer)
    );
    assert.equal(code, 1);
    assert.deepEqual(output, ['{"disk_status":["root","unverified"]}']);
    assert.deepEqual(decodeJson(readFileSync(snapshot, "utf-8")), {
      findings: ["root", "unverified"],
      format: 1,
      media: null,
      observed_at: 1,
    });
    assert.deepEqual(sent, [
      "System disk has less than 10% available. Check host storage. Photos storage could not be verified. Check the mount before uploading.",
    ]);
  })
);

it.effect("delivery test needs only the credential directory", () =>
  Effect.gen(function* checkConfig() {
    const { directory } = stateFixture();
    const sent: string[] = [];
    const errors: unknown[] = [];
    const check = (test: boolean, config: Record<string, string>) =>
      runMonitor(test).pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown(config))
        ),
        Effect.provideService(HostDisk, {
          mountInfo: () => Effect.die("unexpected disk probe"),
          mountKind: () => Effect.die("unexpected disk probe"),
          space: () => Effect.die("unexpected disk probe"),
        }),
        Effect.provideService(Notification, {
          send: (_host, _path, body) =>
            Effect.sync(() => {
              sent.push(body);
              return 200;
            }),
        }),
        Effect.provideService(Console.Console, {
          ...console,
          error: (...args: readonly unknown[]) => {
            errors.push(...args);
          },
        }),
        Effect.provide(NodeServices.layer)
      );
    const config = { CREDENTIALS_DIRECTORY: directory };
    assert.equal(yield* check(true, config), 0);
    assert.equal(yield* check(false, config), 2);
    assert.equal(yield* check(true, {}), 2);
    assert.deepEqual(sent, ["Photos disk monitor delivery test."]);
    assert.deepEqual(errors, [
      "Disk monitor reporting failed",
      "Disk monitor reporting failed",
    ]);
  })
);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
  "compiled monitor writes a private snapshot and sanitizes a credential failure unprivileged",
  () => {
    const { directory, credential, snapshot, receipt } = stateFixture();
    writeFileSync(credential, "https://invalid.example/private-target");
    const cli = fileURLToPath(new URL("../dist/monitor", import.meta.url));
    const check = (...args: string[]) =>
      spawnSync(cli, args, {
        encoding: "utf-8",
        env: {
          PATH: process.env.PATH,
          STATE_DIRECTORY: directory,
          CREDENTIALS_DIRECTORY: directory,
          MEDIA_MOUNT: "/private",
        },
      });
    const help = check("-h");
    assert.equal(help.status, 0);
    assert.equal(help.stdout.trim(), "Usage: monitor [--test]");
    assert.equal(help.stderr, "");
    const invalid = check("--invalid");
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr.trim(), "Usage: monitor [--test]");
    const failed = check();
    assert.equal(failed.status, 2);
    assert.equal(failed.stderr.trim(), "Disk monitor reporting failed");
    assert.equal(failed.stdout.trim(), '{"disk_status":["unverified"]}');
    assert.equal(statSync(snapshot).mode % 0o1000, 0o600);
    const data = readFileSync(snapshot, "utf-8");
    assert.match(
      data,
      /^\{"format":1,"observed_at":[0-9]+,"findings":\["unverified"\],"media":null\}$/u
    );
    assert.equal(
      check("--test").stderr.trim(),
      "Disk monitor reporting failed"
    );
    assert.equal(readFileSync(snapshot, "utf-8"), data);
    writeFileSync(
      receipt,
      `{"findings": ["unverified"], "sent": ${Math.floor(Date.now() / 1000)}}`
    );
    const deduplicated = check();
    assert.equal(deduplicated.status, 1, deduplicated.stderr);
    assert.equal(deduplicated.stderr, "");
  }
);

import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

import { Effect, Exit, FileSystem, Schema } from "effect";

import { GIB, readConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { hostError } from "./error.ts";
import { absent, main, output, run, syscall } from "./host.ts";
import {
  BACKUP_ENV,
  BACKUP_IMAGE,
  BACKUP_PASSWORD,
  backupStaging,
  ROOT,
} from "./render.ts";
import { available, QMP, UNIT } from "./runtime.ts";

const { join } = path;
const host = "work-docker-vm";
const qemuImg = "/usr/bin/qemu-img";
const fileMode = (mode: number) => mode % 4096;
const QmpMessage = Schema.fromJsonString(
  Schema.Struct({
    QMP: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Unknown),
    id: Schema.optional(Schema.String),
    return: Schema.optional(Schema.Unknown),
  })
);
const decodeReply = Schema.decodeUnknownSync(QmpMessage);
const decodeDevices = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      device: Schema.String,
      inserted: Schema.optional(Schema.Struct({ file: Schema.String })),
    })
  )
);
const diskDevice = (devices: unknown, disk: string) => {
  const matches = decodeDevices(devices).filter(
    (device) => device.inserted?.file === disk
  );
  return matches.length === 1 ? matches[0]?.device : undefined;
};

const qmp = (
  socket: string,
  command: string,
  args?: Readonly<Record<string, unknown>>
) =>
  Effect.callback<unknown, ReturnType<typeof hostError>>((resume) => {
    const client = createConnection(socket);
    const lines = createInterface({ input: client });
    const capabilities = "qmp_capabilities";
    let stage = "greeting";
    let settled = false;
    const close = () => {
      settled = true;
      client.destroy();
      lines.close();
    };
    const finish = (
      result: Effect.Effect<unknown, ReturnType<typeof hostError>>
    ) => {
      if (!settled) {
        close();
        resume(result);
      }
    };
    const fail = (message: string) => finish(Effect.fail(hostError(message)));
    const send = (
      execute: string,
      arguments_?: Readonly<Record<string, unknown>>
    ) => {
      stage = execute;
      client.write(
        `${JSON.stringify({ arguments: arguments_, execute, id: execute })}\n`
      );
    };
    client.on("error", () => fail("cannot reach the Work VM monitor"));
    client.once("close", () => fail("Work VM monitor disconnected"));
    lines.on("error", () => fail("cannot read the Work VM monitor"));
    lines.on("line", (line) => {
      try {
        const response = decodeReply(line);
        if (stage === "greeting" && response.QMP) {
          send(capabilities);
        } else if (response.id === stage && response.error) {
          fail(`QMP rejected ${stage}`);
        } else if (response.id === capabilities && stage === capabilities) {
          send(command, args);
        } else if (response.id === command && stage === command) {
          finish(Effect.succeed(response.return));
        }
      } catch {
        fail("invalid Work VM monitor reply");
      }
    });
    return Effect.sync(close);
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.fail(hostError("Work VM monitor command timed out")),
    })
  );

const decodeJobs = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      error: Schema.optional(Schema.String),
      id: Schema.String,
      status: Schema.String,
    })
  )
);
const waitForCapture = Effect.fnUntraced(function* waitForCapture(
  socket: string,
  id: string
) {
  while (true) {
    // Leave the monitor available for the service's graceful powerdown.
    yield* Effect.sleep("1 second");
    const reply = yield* qmp(socket, "query-jobs");
    const jobs = yield* Effect.try({
      catch: () => hostError("invalid Work VM job list"),
      try: () => decodeJobs(reply),
    });
    const current = jobs.find((job) => job.id === id);
    if (!current) {
      return yield* hostError("Work VM backup job disappeared");
    }
    if (current.status === "concluded") {
      return current;
    }
  }
});

export const captureLive = Effect.fnUntraced(function* captureLive(
  socket: string,
  disk: string,
  target: string
) {
  const reply = yield* qmp(socket, "query-block");
  const device = yield* Effect.try({
    catch: () => hostError("invalid Work VM disk list"),
    try: () => diskDevice(reply, disk),
  });
  if (!device) {
    return yield* hostError("Work VM disk is not uniquely identified by QMP");
  }
  const id = `work-docker-offsite-backup-${randomUUID()}`;
  const job = yield* Effect.acquireUseRelease(
    qmp(socket, "drive-backup", {
      "auto-dismiss": false,
      device,
      format: "qcow2",
      "job-id": id,
      mode: "existing",
      sync: "full",
      target,
    }),
    () =>
      waitForCapture(socket, id).pipe(
        Effect.timeoutOrElse({
          duration: "2 hours",
          orElse: () => Effect.fail(hostError("QMP backup timed out")),
        })
      ),
    (_, exit) =>
      Effect.gen(function* releaseJob() {
        if (Exit.isFailure(exit)) {
          yield* qmp(socket, "job-cancel", { id }).pipe(Effect.ignore);
        }
        yield* qmp(socket, "job-dismiss", { id }).pipe(Effect.ignore);
      })
  );
  if (job.error) {
    return yield* hostError("Work VM live disk capture failed");
  }
});

const privateFile = Effect.fnUntraced(function* privateFile(file: string) {
  const info = yield* syscall(() => lstat(file));
  if (!info.isFile() || info.uid !== 0 || fileMode(info.mode) !== 0o600) {
    return yield* hostError(
      "Work backup credentials must be root-owned mode 0600 regular files"
    );
  }
});

export const backupEnvironment = (env: NodeJS.ProcessEnv) => {
  const { B2_ACCOUNT_ID, B2_ACCOUNT_KEY, RESTIC_REPOSITORY } = env;
  if (
    !B2_ACCOUNT_ID ||
    !B2_ACCOUNT_KEY ||
    !RESTIC_REPOSITORY ||
    !/^b2:(?!gwkline-homelab-nas:)[a-z\d-]+:\/\S+$/iu.test(RESTIC_REPOSITORY)
  ) {
    return Effect.fail(
      hostError("a separate Work B2 repository and key are required")
    );
  }
  return Effect.succeed({
    B2_ACCOUNT_ID,
    B2_ACCOUNT_KEY,
    RESTIC_CACHE_DIR: "/tmp/work-docker-restic-cache",
    RESTIC_PASSWORD_FILE: BACKUP_PASSWORD,
    RESTIC_REPOSITORY,
    TZ: "UTC",
  });
};

export const captureStopped = (disk: string, target: string) =>
  run(qemuImg, ["convert", "-f", "qcow2", "-O", "qcow2", disk, target]);

const captureDisk = Effect.fnUntraced(function* captureDisk(
  config: Config,
  disk: string,
  target: string,
  group: number
) {
  const fs = yield* FileSystem.FileSystem;
  if (yield* absent(QMP)) {
    const state = yield* output("/usr/bin/systemctl", [
      "show",
      UNIT,
      "--property=ActiveState",
      "--value",
    ]);
    if (state !== "inactive" && state !== "failed") {
      return yield* Effect.fail(
        hostError("Work VM is not stopped and has no QMP socket")
      );
    }
    yield* captureStopped(disk, target);
  } else {
    yield* run(qemuImg, [
      "create",
      "-f",
      "qcow2",
      target,
      `${config.disk_gib}G`,
    ]);
    yield* fs.chown(target, 0, group);
    yield* fs.chmod(target, 0o660);
    yield* captureLive(QMP, disk, target);
    yield* fs.chmod(target, 0o600);
  }
  yield* run(qemuImg, ["check", "-f", "qcow2", target]);
});

const backup = Effect.fnUntraced(function* backup(config: Config) {
  const fs = yield* FileSystem.FileSystem;
  yield* privateFile(BACKUP_ENV);
  yield* privateFile(BACKUP_PASSWORD);
  const env = yield* backupEnvironment(process.env);
  const staging = backupStaging(config);
  const published = join(staging, BACKUP_IMAGE);
  const disk = join(config.mount, "vm", "disk.qcow2");
  if (
    (yield* available(config)) <
    (config.disk_gib + config.stop_gib + 1) * GIB
  ) {
    return yield* Effect.fail(
      hostError("insufficient filesystem headroom for Work VM backup")
    );
  }
  const info = yield* syscall(() => lstat(staging));
  if (!info.isDirectory() || info.uid !== 0 || fileMode(info.mode) !== 0o710) {
    return yield* Effect.fail(
      hostError("Work VM staging directory must be root-owned mode 0710")
    );
  }
  if (!(yield* absent(published))) {
    return yield* Effect.fail(
      hostError("remove the stale staged Work VM image before retrying")
    );
  }
  yield* Effect.acquireUseRelease(
    fs.makeTempDirectory({ directory: staging, prefix: "capture-" }),
    (directory) =>
      Effect.gen(function* captureAndUpload() {
        const target = join(directory, BACKUP_IMAGE);
        yield* fs.chown(directory, 0, info.gid);
        yield* fs.chmod(directory, 0o710);
        yield* captureDisk(config, disk, target, info.gid);
        yield* Effect.acquireUseRelease(
          fs.link(target, published),
          () =>
            Effect.gen(function* upload() {
              const options = {
                env,
                extendEnv: false,
                stdin: "ignore",
              } as const;
              yield* run(
                "/usr/bin/restic",
                [
                  "--retry-lock=30m",
                  "backup",
                  "--host",
                  host,
                  "--limit-upload",
                  "4000",
                  published,
                ],
                options
              );
              yield* run(
                "/usr/bin/restic",
                [
                  "--retry-lock=30m",
                  "forget",
                  "--host",
                  host,
                  "--keep-daily",
                  "14",
                  "--keep-weekly",
                  "8",
                  "--prune",
                ],
                options
              );
            }),
          () => fs.remove(published, { force: true }).pipe(Effect.orDie)
        );
      }),
    (directory) =>
      fs.remove(directory, { force: true, recursive: true }).pipe(Effect.orDie)
  );
});

main(
  import.meta.url,
  Effect.gen(function* backupMain() {
    const { config } = yield* readConfig(join(ROOT, "vm.json"));
    yield* backup(config);
  })
);

import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

import { Effect, FileSystem, Schema } from "effect";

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
const job = "work-docker-offsite-backup";
const fileMode = (mode: number) => mode % 4096;
const QmpMessage = Schema.fromJsonString(
  Schema.Struct({
    QMP: Schema.optional(Schema.Unknown),
    data: Schema.optional(
      Schema.Struct({
        device: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      })
    ),
    error: Schema.optional(Schema.Unknown),
    event: Schema.optional(Schema.String),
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

export const captureLive = (socket: string, disk: string, target: string) =>
  Effect.callback(
    (
      resume: (
        result: Effect.Effect<void, ReturnType<typeof hostError>>
      ) => void
    ) => {
      const client = createConnection(socket);
      const lines = createInterface({ input: client });
      let timer: NodeJS.Timeout;
      let stage = "greeting";
      let settled = false;
      const close = () => {
        clearTimeout(timer);
        if (stage === "drive-backup" && client.writable) {
          client.end(
            `${JSON.stringify({
              arguments: { device: job, force: true },
              execute: "block-job-cancel",
            })}\n`
          );
          client.destroySoon();
        } else {
          client.destroy();
        }
        lines.close();
      };
      const finish = (message?: string) => {
        if (settled) {
          return;
        }
        settled = true;
        close();
        resume(message ? Effect.fail(hostError(message)) : Effect.void);
      };
      const deadline = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => finish("QMP backup timed out"), ms);
      };
      const send = (
        execute: string,
        args?: Readonly<Record<string, unknown>>
      ) => {
        stage = execute;
        deadline(execute === "drive-backup" ? 2 * 3_600_000 : 5000);
        client.write(
          `${JSON.stringify({ arguments: args, execute, id: execute })}\n`
        );
      };
      deadline(5000);
      client.on("error", () => finish("cannot reach the Work VM monitor"));
      client.once("close", () => finish("Work VM monitor disconnected"));
      lines.on("error", () => finish("cannot read the Work VM monitor"));
      lines.on("line", (line) => {
        try {
          const response = decodeReply(line);
          if (stage === "greeting" && response.QMP) {
            send("qmp_capabilities");
          } else if (response.id === stage && response.error) {
            finish(`QMP rejected ${stage}`);
          } else if (stage === "qmp_capabilities" && response.id === stage) {
            send("query-block");
          } else if (stage === "query-block" && response.id === stage) {
            const device = diskDevice(response.return, disk);
            if (!device) {
              finish("Work VM disk is not uniquely identified by QMP");
              return;
            }
            send("drive-backup", {
              device,
              format: "qcow2",
              "job-id": job,
              mode: "existing",
              sync: "full",
              target,
            });
          } else if (
            stage === "drive-backup" &&
            response.data?.device === job
          ) {
            if (
              response.event === "BLOCK_JOB_COMPLETED" &&
              !response.data.error
            ) {
              stage = "done";
              finish();
            } else if (
              response.event === "BLOCK_JOB_COMPLETED" ||
              response.event === "BLOCK_JOB_CANCELLED" ||
              response.event === "BLOCK_JOB_ERROR"
            ) {
              finish("Work VM live disk capture failed");
            }
          }
        } catch {
          finish("invalid Work VM monitor reply");
        }
      });
      return Effect.sync(close);
    }
  );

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

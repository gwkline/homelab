import { Buffer } from "node:buffer";
import { request } from "node:https";
import nodePath from "node:path";

import {
  Clock,
  Config,
  ConfigProvider,
  Console,
  Context,
  Data,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect";
import { catch as catchEffect } from "effect/Effect";

import {
  encodeCapacity,
  evaluate,
  HostDisk,
  normalizeUuid,
} from "./storage.ts";
import type { Capacity, StorageResult } from "./storage.ts";

export const REMINDER_SECONDS = 6 * 3600;
const messages = {
  pressure: "Photos storage has less than 25% available. Pause imports.",
  ready: "Photos disk checks passed.",
  root: "System disk has less than 10% available. Check host storage.",
  test: "Photos disk monitor delivery test.",
  unverified:
    "Photos storage could not be verified. Check the mount before uploading.",
};
type Finding = Exclude<keyof typeof messages, "test">;

const summarizeObservation = (
  root: "root" | "unverified" | null,
  result: StorageResult
) => {
  const findings = new Set<Finding>();
  if (root !== null) {
    findings.add(root);
  }
  if (result.status !== "ready") {
    findings.add(result.status === "pressure" ? "pressure" : "unverified");
  }
  const volume = "capacity" in result ? result.capacity : null;
  return {
    findings:
      findings.size === 0 ? ["ready" as const] : [...findings].toSorted(),
    volume,
  };
};

export const observe = Effect.fnUntraced(function* observeDisks(
  mount: string,
  uuid: string
) {
  const disk = yield* HostDisk;
  const root = yield* Effect.gen(function* observeRoot() {
    const info = yield* disk.mountInfo("/");
    const stats = yield* disk.space("/");
    if (stats.blocks <= 0n || info.readOnly) {
      return "unverified" as const;
    }
    return stats.available * 10n < stats.blocks ? ("root" as const) : null;
  }).pipe(Effect.orElseSucceed(() => "unverified" as const));
  return summarizeObservation(root, yield* evaluate(mount, uuid, 0n));
});

const writePrivate = Effect.fnUntraced(function* replacePrivateFile(
  directory: string,
  name: string,
  contents: string
) {
  const fs = yield* FileSystem.FileSystem;
  const temporary = yield* fs.makeTempDirectoryScoped({
    directory,
    prefix: ".photos-",
  });
  const path = nodePath.join(temporary, name);
  yield* fs.writeFileString(path, contents, { flag: "wx", mode: 0o600 });
  yield* fs.rename(path, nodePath.join(directory, name));
}, Effect.scoped);

const encodeSnapshot = (
  findings: readonly Finding[],
  volume: Capacity | null,
  now: number
) =>
  `{"format":1,"observed_at":${now},"findings":${JSON.stringify(findings)},"media":${volume === null ? "null" : `{${encodeCapacity(volume)}}`}}`;

export const writeSnapshot = (
  directory: string,
  findings: readonly Finding[],
  volume: Capacity | null,
  now: number
) =>
  writePrivate(directory, "disk.json", encodeSnapshot(findings, volume, now));

export const ReportingError = Data.TaggedError("ReportingError")<
  Record<never, never>
>;
type NotificationFailure = InstanceType<typeof ReportingError>;

export class Notification extends Context.Service<
  Notification,
  {
    readonly send: (
      hostname: string,
      path: string,
      body: string
    ) => Effect.Effect<number, NotificationFailure>;
  }
>()("homelab/photos/Notification") {}

export const NotificationLive = Layer.succeed(Notification, {
  send: (hostname, path, body) =>
    Effect.callback<number, NotificationFailure>((resume, signal) => {
      const req = request(
        {
          agent: false,
          headers: { "Content-Length": Buffer.byteLength(body) },
          hostname,
          method: "POST",
          path,
          signal,
        },
        (response) => {
          resume(Effect.succeed(response.statusCode ?? 0));
          response.destroy();
        }
      );
      req.once("error", () => resume(Effect.fail(new ReportingError())));
      req.end(body);
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.mapError(() => new ReportingError())
    ),
});

export const notify = Effect.fnUntraced(function* sendNotification(
  credential: string,
  findings: readonly (keyof typeof messages)[]
) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(credential);
  const topic = bytes.some((byte) => byte > 127)
    ? undefined
    : /^https:\/\/ntfy\.sh\/(?<topic>[a-zA-Z0-9_-]{22,64})$/u.exec(
        Buffer.from(bytes).toString("ascii").trim()
      )?.groups?.topic;
  if (topic === undefined) {
    return yield* new ReportingError();
  }
  const transport = yield* Notification;
  const code = yield* transport.send(
    "ntfy.sh",
    `/${topic}`,
    findings.map((finding) => messages[finding]).join(" ")
  );
  if (code !== 200) {
    return yield* new ReportingError();
  }
});

const decodeReceipt = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      findings: Schema.Array(Schema.String),
      sent: Schema.optionalKey(Schema.Unknown),
    })
  )
);

const encodeReceipt = (findings: readonly Finding[], sent: number) =>
  JSON.stringify({ findings, sent });

const reminderDue = (
  previous: {
    readonly findings: readonly string[];
    readonly sent?: unknown;
  } | null,
  findings: readonly Finding[],
  now: number
) => {
  if (
    previous?.findings.length !== findings.length ||
    !findings.every((finding, i) => previous.findings[i] === finding)
  ) {
    return true;
  }
  if (findings.length === 1 && findings[0] === "ready") {
    return false;
  }
  const { sent } = previous;
  return (
    typeof sent !== "number" ||
    !Number.isInteger(sent) ||
    now < sent ||
    now - sent >= REMINDER_SECONDS
  );
};

export const report = Effect.fnUntraced(function* reportObservation(
  directory: string,
  credential: string,
  findings: readonly Finding[],
  now: number
) {
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs
    .readFileString(nodePath.join(directory, "last.json"))
    .pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed("")
      )
    );
  const previous = yield* decodeReceipt(contents).pipe(
    Effect.orElseSucceed(() => null)
  );
  if (reminderDue(previous, findings, now)) {
    yield* notify(credential, findings);
    yield* writePrivate(directory, "last.json", encodeReceipt(findings, now));
  }
});

const encodeStatus = (findings: readonly Finding[]) =>
  JSON.stringify({ disk_status: findings });

export const monitorConfigLayer = (env?: Record<string, string>) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({ env, preserveEmptyStrings: true })
  );

export const runMonitor = Effect.fnUntraced(
  function* monitorDisk(test: boolean) {
    const credentials = yield* Config.String("CREDENTIALS_DIRECTORY");
    const credential = nodePath.join(credentials, "notify-url");
    if (test) {
      yield* notify(credential, ["test"]);
      return 0;
    }
    const directory = yield* Config.String("STATE_DIRECTORY");
    const mount = yield* Config.option(Config.String("MEDIA_MOUNT"));
    const mediaUuid = yield* Config.option(Config.String("MEDIA_UUID"));
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const uuid = normalizeUuid(Option.getOrUndefined(mediaUuid));
    const { findings, volume } =
      Option.isSome(mount) && uuid !== null
        ? yield* observe(mount.value, uuid)
        : { findings: ["unverified" as const], volume: null };
    yield* Console.log(encodeStatus(findings));
    const snapshot = yield* Effect.exit(
      writeSnapshot(directory, findings, volume, now)
    );
    yield* report(directory, credential, findings, now);
    if (Exit.isFailure(snapshot)) {
      return yield* Effect.failCause(snapshot.cause);
    }
    return findings.length === 1 && findings[0] === "ready" ? 0 : 1;
  },
  catchEffect(() =>
    Console.error("Disk monitor reporting failed").pipe(Effect.as(2))
  )
);

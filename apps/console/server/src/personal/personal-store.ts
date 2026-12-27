import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  CreatePersonalItemRequest,
  PersonalStorageLifetime,
  UpdatePersonalItemRequest,
} from "@homelab/api/personal";
import { PersonalItem } from "@homelab/api/personal";
import { Data, Effect, Option, Schema, Semaphore } from "effect";

export class PersonalStoreError extends Data.TaggedError("PersonalStoreError")<{
  readonly state: "invalid" | "unavailable";
}> {}

export interface PersonalStore {
  readonly lifetime: PersonalStorageLifetime;
  readonly lifetimeNotice: string;
  readonly list: () => Effect.Effect<
    readonly PersonalItem[],
    PersonalStoreError
  >;
  readonly create: (
    request: CreatePersonalItemRequest,
    nowIso: string
  ) => Effect.Effect<PersonalItem, PersonalStoreError>;
  readonly update: (
    id: string,
    request: UpdatePersonalItemRequest,
    nowIso: string
  ) => Effect.Effect<PersonalItem | null, PersonalStoreError>;
}

type Records = Pick<PersonalStore, "list"> & {
  readonly save: (
    items: readonly PersonalItem[]
  ) => Effect.Effect<void, PersonalStoreError>;
};

const store = (
  lifetime: PersonalStorageLifetime,
  lifetimeNotice: string,
  records: Records
): Effect.Effect<PersonalStore> =>
  Effect.gen(function* () {
    const writes = yield* Semaphore.make(1);
    const create: PersonalStore["create"] = (request, nowIso) =>
      writes.withPermit(
        Effect.gen(function* () {
          const items = yield* records.list();
          const item: PersonalItem = {
            counterparty: request.counterparty ?? null,
            createdAt: nowIso,
            dueDate: request.dueDate ?? null,
            id: randomUUID(),
            kind: request.kind,
            note: request.note ?? null,
            reviewedAt: null,
            sourceScope: "manual",
            status: request.status ?? "open",
            title: request.title,
            updatedAt: nowIso,
          };
          yield* records.save([...items, item]);
          return item;
        })
      );
    const update: PersonalStore["update"] = (id, request, nowIso) =>
      writes.withPermit(
        Effect.gen(function* () {
          const items = yield* records.list();
          const previous = items.find((item) => item.id === id);
          if (!previous) {
            return null;
          }
          const item = { ...previous, ...request, updatedAt: nowIso };
          yield* records.save(
            items.map((entry) => (entry.id === id ? item : entry))
          );
          return item;
        })
      );
    return { create, lifetime, lifetimeNotice, list: records.list, update };
  });

export const ephemeralPersonalStore = Effect.suspend(() => {
  let items: readonly PersonalItem[] = [];
  return store(
    "ephemeral-memory",
    "Nonpersistent preview: items live only in server memory and are cleared on restart.",
    {
      list: () => Effect.sync(() => items),
      save: (next) =>
        Effect.sync(() => {
          items = next;
        }),
    }
  );
});

const RecordsJson = Schema.fromJsonString(
  Schema.Array(PersonalItem).check(
    Schema.makeFilter(
      (items) => new Set(items.map((item) => item.id)).size === items.length
    )
  )
);
const decodeRecords = Schema.decodeUnknownOption(RecordsJson, {
  onExcessProperty: "error",
});
const encodeRecords = Schema.encodeEffect(RecordsJson);
const invalid = new PersonalStoreError({ state: "invalid" });
const unavailable = new PersonalStoreError({ state: "unavailable" });
const missingFile = Symbol("missing personal file");
const readFlags =
  // eslint-disable-next-line no-bitwise -- POSIX open combines flags as a bitmask.
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const io = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({ catch: () => unavailable, try: run });

const readFrom = (file: string) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: (error) =>
        error instanceof Error && "code" in error && error.code === "ENOENT"
          ? missingFile
          : unavailable,
      try: () => open(file, readFlags),
    }),
    (handle) =>
      Effect.gen(function* () {
        const info = yield* io(() => handle.stat());
        if (!info.isFile()) {
          return yield* unavailable;
        }
        const raw = yield* io(() => handle.readFile("utf-8"));
        const items = decodeRecords(raw);
        return Option.isSome(items) ? items.value : yield* invalid;
      }),
    (handle) => io(() => handle.close()).pipe(Effect.ignore)
  ).pipe(
    Effect.catchIf(
      (error) => error === missingFile,
      () =>
        io(() => stat(path.dirname(file))).pipe(
          Effect.flatMap((parent) =>
            parent.isDirectory() ? Effect.succeed([]) : Effect.fail(unavailable)
          )
        )
    )
  );

const saveTo = (file: string, items: readonly PersonalItem[]) =>
  Effect.gen(function* () {
    const data = yield* encodeRecords(items).pipe(
      Effect.mapError(() => invalid)
    );
    yield* Effect.acquireUseRelease(
      io(() => mkdtemp(path.join(path.dirname(file), ".personal-"))),
      (temporary) =>
        Effect.gen(function* () {
          const draft = path.join(temporary, "records.json");
          yield* io(() => writeFile(draft, data, { flag: "wx", mode: 0o600 }));
          yield* io(() => rename(draft, file));
        }),
      (temporary) =>
        io(() => rm(temporary, { force: true, recursive: true })).pipe(
          Effect.ignore
        )
    );
  }).pipe(Effect.uninterruptible);

export const isolatedFilePersonalStore = (
  file: string
): Effect.Effect<PersonalStore> =>
  store(
    "isolated-file",
    "Isolated local file: items persist only in the configured personal store file.",
    {
      list: () =>
        file.trim() === "" ? Effect.fail(unavailable) : readFrom(file),
      save: (items) => saveTo(file, items),
    }
  );

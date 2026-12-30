import { randomUUID } from "node:crypto";

import { ActionActor, WakeTargetAlias } from "@homelab/api/actions";
import type { WakeStatus } from "@homelab/api/actions";
import { Clock, Config, Effect, FileSystem, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { appendActionAudit } from "./action-audit.ts";
import { actionFailure } from "./action-kube-transport.ts";
import type { Transport } from "./action-kube-transport.ts";
import { isWakeOwner, wakeOwner } from "./wol-owner.ts";
import type { WakeObservation } from "./wol-phase.ts";
import { evaluateWakePhase, iso, notes, timestamp } from "./wol-phase.ts";

export { evaluateWakePhase } from "./wol-phase.ts";

const cooldownMs = 60_000;
const timeoutMs = 10 * 60_000;
const observing = new Set<WakeStatus["phase"]>([
  "sent",
  "fresh-host-heartbeat",
  "node-ready",
]);

const createWakeActions = (
  actors: ReadonlySet<string>,
  audit: (
    entry: Parameters<typeof appendActionAudit>[1]
  ) => Effect.Effect<void, ReturnType<typeof actionFailure>>,
  settings: {
    readonly owner: string;
    readonly aliases: ReadonlySet<string>;
    readonly send: (
      alias: string
    ) => Effect.Effect<void, ReturnType<typeof actionFailure>>;
    readonly observe: (
      alias: string,
      requestedAt: string
    ) => Effect.Effect<WakeObservation>;
  } | null
) => {
  const records = new Map<string, WakeStatus>();
  const attempts = new Map<string, number>();
  const inFlight = new Set<string>();
  const authorize = Effect.fnUntraced(function* (alias: string) {
    const actor = yield* ActionActor;
    if (settings === null) {
      return yield* actionFailure("unavailable");
    }
    if (!actors.has(actor) || !(yield* isWakeOwner(settings.owner))) {
      return yield* actionFailure("forbidden");
    }
    if (!settings.aliases.has(alias)) {
      return yield* actionFailure("not-eligible");
    }
    return { actor, settings };
  });
  return {
    GetWakeStatus: Effect.fnUntraced(function* ({
      alias,
    }: {
      readonly alias: string;
    }) {
      if (settings === null) {
        return null;
      }
      yield* authorize(alias);
      const record = records.get(alias);
      if (record === undefined) {
        return null;
      }
      const observation = observing.has(record.phase)
        ? yield* settings.observe(alias, record.requestedAt)
        : {};
      const current = records.get(alias);
      if (current !== record) {
        return current ?? null;
      }
      const now = yield* Clock.currentTimeMillis;
      const status = evaluateWakePhase(record, observation, now, timeoutMs);
      records.set(alias, status);
      return status;
    }),
    WakeMachine: Effect.fnUntraced(function* ({
      alias,
      confirmation,
    }: {
      readonly alias: string;
      readonly confirmation: string;
    }) {
      const { actor, settings: allowed } = yield* authorize(alias);
      if (confirmation !== alias) {
        return yield* actionFailure("confirmation-required");
      }
      const now = yield* Clock.currentTimeMillis;
      if (
        inFlight.has(alias) ||
        now - (attempts.get(alias) ?? -Infinity) < cooldownMs
      ) {
        return yield* actionFailure("conflict");
      }
      const entry = {
        action: "WakeMachine",
        actor,
        at: iso(now),
        id: randomUUID(),
        phase: "requested",
        target: { name: alias, namespace: "wake-on-lan" },
      } as const;
      const record: WakeStatus = {
        alias,
        freshHeartbeatAt: null,
        id: entry.id,
        nodeReadyAt: null,
        note: notes.requested,
        phase: "requested",
        requestedAt: entry.at,
        sentAt: null,
        servicesRecoveredAt: null,
        timedOutAt: null,
      };
      inFlight.add(alias);
      attempts.set(alias, now);
      return yield* Effect.gen(function* () {
        yield* audit(entry);
        records.set(alias, record);
        const result = yield* Effect.result(
          allowed.send(alias).pipe(Effect.interruptible)
        );
        const at = iso(yield* Clock.currentTimeMillis);
        const status: WakeStatus =
          result._tag === "Success"
            ? { ...record, note: notes.sent, phase: "sent", sentAt: at }
            : {
                ...record,
                note: "The LAN sender did not confirm a packet send.",
              };
        records.set(alias, status);
        let phase: "succeeded" | "unknown" | "failed" = "succeeded";
        if (result._tag === "Failure") {
          phase =
            result.failure.code === "unknown-outcome" ? "unknown" : "failed";
        }
        yield* audit({
          ...entry,
          at,
          phase,
        }).pipe(Effect.mapError(() => actionFailure("unknown-outcome")));
        if (result._tag === "Failure") {
          return yield* actionFailure("unavailable");
        }
        return status;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inFlight.delete(alias);
          })
        )
      );
    }, Effect.uninterruptible),
  };
};

const urlOf = (value: string) => {
  // slop: URL rejects malformed private configuration synchronously
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/wake" &&
      !url.search &&
      !url.hash
      ? url.href
      : null;
  } catch {
    return null;
  }
};

const Evidence = Schema.fromJsonString(
  Schema.Struct({
    alias: WakeTargetAlias,
    checkedAt: Schema.String,
    hostHeartbeatAt: Schema.NullOr(Schema.String),
    nodeLeaseRenewedAt: Schema.NullOr(Schema.String),
    nodeReady: Schema.Boolean,
    servicesRecovered: Schema.Boolean,
  })
);

const unacknowledged = (status: number) =>
  actionFailure(
    status >= 200 && status < 300 ? "unknown-outcome" : "unavailable"
  );

export const wolActions = Effect.fnUntraced(function* (
  actors: ReadonlySet<string>,
  send: Transport
) {
  const audit = (entry: Parameters<typeof appendActionAudit>[1]) =>
    appendActionAudit(send, entry);
  const fs = yield* FileSystem.FileSystem;
  const client = yield* HttpClient.HttpClient;
  const enabled = yield* Config.Boolean("CONSOLE_WOL_ENABLED").pipe(
    Config.withDefault(false),
    Effect.orElseSucceed(() => false)
  );
  if (!enabled) {
    return createWakeActions(actors, audit, null);
  }
  const config = yield* Effect.option(
    Effect.all({
      aliases: Config.String("CONSOLE_WOL_ALLOWED_ALIASES"),
      evidenceDir: Config.String("CONSOLE_WOL_EVIDENCE_DIR").pipe(
        Config.withDefault("")
      ),
      owner: wakeOwner,
      tokenFile: Config.String("CONSOLE_WOL_SENDER_TOKEN_FILE"),
      url: Config.String("CONSOLE_WOL_SENDER_URL"),
    })
  );
  if (Option.isNone(config)) {
    return createWakeActions(actors, audit, null);
  }
  const { aliases, evidenceDir, owner, tokenFile, url } = config.value;
  const decoded = Schema.decodeUnknownOption(
    Schema.NonEmptyArray(WakeTargetAlias)
  )(aliases.split(/[\s,]+/u).filter(Boolean));
  const endpoint = urlOf(url);
  if (
    Option.isNone(decoded) ||
    endpoint === null ||
    owner.trim() === "" ||
    tokenFile.trim() === ""
  ) {
    return createWakeActions(actors, audit, null);
  }
  return createWakeActions(actors, audit, {
    aliases: new Set(decoded.value),
    observe: Effect.fnUntraced(function* (alias, requestedAt) {
      if (evidenceDir === "") {
        return {};
      }
      const value = yield* fs
        .readFileString(`${evidenceDir}/${alias}.json`)
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(Evidence, { onExcessProperty: "error" })
          ),
          Effect.timeout("1 second"),
          Effect.option
        );
      const now = yield* Clock.currentTimeMillis;
      if (Option.isNone(value) || value.value.alias !== alias) {
        return {};
      }
      const checkedAt = timestamp(value.value.checkedAt);
      return checkedAt > timestamp(requestedAt) &&
        checkedAt <= now &&
        now - checkedAt <= cooldownMs
        ? value.value
        : {};
    }),
    owner,
    send: Effect.fnUntraced(function* (alias) {
      const token = yield* fs.readFileString(tokenFile).pipe(
        Effect.map((value) => value.trim()),
        Effect.timeout("1 second"),
        Effect.mapError(() => actionFailure("unavailable"))
      );
      if (!/^[!-~]+$/u.test(token)) {
        return yield* actionFailure("unavailable");
      }
      const response = yield* HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.bodyJsonUnsafe({ alias }),
        HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
        client.execute,
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "error",
        }),
        Effect.timeout("4 seconds"),
        Effect.mapError(() => actionFailure("unknown-outcome"))
      );
      if (response.status !== 204) {
        return yield* unacknowledged(response.status);
      }
    }),
  });
});

import { decodeSnapshot, encodeSnapshot } from "./decode.ts";
import type {
  DeliveryState,
  InboxItem,
  OutboxEntry,
  ReminderEvent,
} from "./decode.ts";

export const isDeliveryConfirmed = (state: DeliveryState): boolean =>
  state === "received" || state === "read";

export interface ReminderOutboxStore {
  readonly get: (eventKey: string) => OutboxEntry | undefined;
  readonly save: (entry: OutboxEntry) => void;
  readonly entries: () => Iterable<OutboxEntry>;
}

export const makeInMemoryOutboxStore = (snapshot = "[]") => {
  const entries = new Map(
    decodeSnapshot(snapshot).map((entry) => [entry.eventKey, entry])
  );
  return {
    entries: () => entries.values(),
    get: (eventKey: string) => entries.get(eventKey),
    save: (entry: OutboxEntry) => {
      entries.set(entry.eventKey, entry);
    },
    snapshot: () => encodeSnapshot([...entries.values()]),
  } satisfies ReminderOutboxStore & { snapshot: () => string };
};

interface PrimaryPayload {
  readonly eventKey: string;
  readonly opaqueRef: string;
  readonly attempt: number;
}

export interface ReminderDeliveryPolicy {
  readonly optedIn: boolean;
  readonly maxPrimaryAttempts: number;
  readonly receiptTimeoutMs: number;
  readonly quietHours?: {
    readonly startHourUtc: number;
    readonly endHourUtc: number;
  };
}

const isQuiet = (
  nowMs: number,
  quietHours: ReminderDeliveryPolicy["quietHours"]
) => {
  if (quietHours === undefined) {
    return false;
  }
  const { endHourUtc, startHourUtc } = quietHours;
  const hour = new Date(nowMs).getUTCHours();
  return startHourUtc <= endHourUtc
    ? hour >= startHourUtc && hour < endHourUtc
    : hour >= startHourUtc || hour < endHourUtc;
};

const inboxItem = (item: InboxItem): InboxItem => ({
  deliveredAtMs: item.deliveredAtMs,
  eventKey: item.eventKey,
  opaqueRef: item.opaqueRef,
  readAtMs: item.readAtMs,
  state: item.state,
});

const diagnostics = (entry: OutboxEntry) => ({
  acceptedAtMs: entry.acceptedAtMs,
  eventKey: entry.eventKey,
  expiresAtMs: entry.expiresAtMs,
  fallbackAtMs: entry.inbox?.deliveredAtMs ?? null,
  opaqueRef: entry.opaqueRef,
  primaryAttempts: entry.primaryAttempts,
  queuedAtMs: entry.queuedAtMs,
  readAtMs: entry.readAtMs,
  receivedAtMs: entry.receivedAtMs,
  state: entry.state,
});

interface DeliveryDependencies {
  readonly policy: ReminderDeliveryPolicy;
  readonly primary: (payload: PrimaryPayload) => "accepted" | "unknown";
  readonly store: ReminderOutboxStore;
}

const enqueue = (
  store: ReminderOutboxStore,
  { eventKey, expiresAtMs, opaqueRef }: ReminderEvent,
  nowMs: number
) => {
  if (eventKey.trim() === "") {
    return null;
  }
  const existing = store.get(eventKey);
  if (existing !== undefined) {
    return diagnostics(existing);
  }
  const entry: OutboxEntry = {
    acceptedAtMs: null,
    eventKey,
    expiresAtMs,
    inbox: null,
    opaqueRef,
    primaryAttempts: 0,
    queuedAtMs: nowMs,
    readAtMs: null,
    receivedAtMs: null,
    state: "queued",
  };
  store.save(entry);
  return diagnostics(entry);
};

const attemptPrimary = (
  { primary, store }: DeliveryDependencies,
  entry: OutboxEntry,
  nowMs: number
): OutboxEntry => {
  const { eventKey, opaqueRef } = entry;
  const attempt = entry.primaryAttempts + 1;
  // Consume the attempt before calling the transport, even if its result is lost.
  const pending = {
    ...entry,
    primaryAttempts: attempt,
    state: "unknown",
  } as const;
  store.save(pending);
  if (primary({ attempt, eventKey, opaqueRef }) !== "accepted") {
    return pending;
  }
  const accepted = {
    ...pending,
    acceptedAtMs: nowMs,
    state: "accepted",
  } as const;
  store.save(accepted);
  return accepted;
};

const canAttemptPrimary = (entry: OutboxEntry, budget: number) =>
  entry.acceptedAtMs === null &&
  Number.isSafeInteger(budget) &&
  entry.primaryAttempts < budget;

const step = (
  dependencies: DeliveryDependencies,
  eventKey: string,
  nowMs: number
) => {
  const { policy, store } = dependencies;
  if (!policy.optedIn) {
    return { optedOut: true } as const;
  }
  let entry = store.get(eventKey);
  if (
    entry === undefined ||
    isDeliveryConfirmed(entry.state) ||
    entry.inbox !== null
  ) {
    return entry === undefined ? null : diagnostics(entry);
  }
  if (entry.state === "accepted" && entry.acceptedAtMs !== null) {
    if (nowMs - entry.acceptedAtMs < policy.receiptTimeoutMs) {
      return diagnostics(entry);
    }
    entry = { ...entry, state: "unknown" };
    store.save(entry);
  }
  if (nowMs >= entry.expiresAtMs || isQuiet(nowMs, policy.quietHours)) {
    return diagnostics(entry);
  }

  if (canAttemptPrimary(entry, policy.maxPrimaryAttempts)) {
    entry = attemptPrimary(dependencies, entry, nowMs);
    if (
      entry.state === "accepted" ||
      canAttemptPrimary(entry, policy.maxPrimaryAttempts)
    ) {
      return diagnostics(entry);
    }
  }

  const next: OutboxEntry = {
    ...entry,
    inbox: {
      deliveredAtMs: nowMs,
      eventKey,
      opaqueRef: entry.opaqueRef,
      readAtMs: null,
      state: "queued",
    },
    state: "unknown",
  };
  store.save(next);
  return diagnostics(next);
};

const acknowledge = (
  { policy, store }: DeliveryDependencies,
  eventKey: string,
  nowMs: number,
  kind: "received" | "read",
  source: "primary" | "inbox"
) => {
  const entry = policy.optedIn ? store.get(eventKey) : undefined;
  if (entry === undefined || (source === "inbox" && entry.inbox === null)) {
    return null;
  }
  const reading = kind === "read";
  const { inbox } = entry;
  const next: OutboxEntry = {
    ...entry,
    inbox:
      source === "inbox" && inbox !== null
        ? {
            ...inbox,
            readAtMs: reading ? (inbox.readAtMs ?? nowMs) : inbox.readAtMs,
            state: reading || inbox.state === "read" ? "read" : "received",
          }
        : inbox,
    readAtMs: reading ? (entry.readAtMs ?? nowMs) : entry.readAtMs,
    receivedAtMs: entry.receivedAtMs ?? nowMs,
    state: reading || entry.state === "read" ? "read" : "received",
  };
  store.save(next);
  return diagnostics(next);
};

export const makeReminderDeliveryEngine = (
  dependencies: DeliveryDependencies
) => {
  const { policy, store } = dependencies;
  return {
    enqueue: (event: ReminderEvent, nowMs: number) =>
      enqueue(store, event, nowMs),
    getDiagnostics: (eventKey: string) => {
      const entry = store.get(eventKey);
      return entry === undefined ? null : diagnostics(entry);
    },
    listInbox: () =>
      policy.optedIn
        ? [...store.entries()].flatMap(({ inbox }) =>
            inbox === null ? [] : [inboxItem(inbox)]
          )
        : [],
    optedIn: policy.optedIn,
    recordRead: (eventKey: string, nowMs: number, source?: "inbox") =>
      acknowledge(
        dependencies,
        eventKey,
        nowMs,
        "read",
        source ?? (store.get(eventKey)?.inbox ? "inbox" : "primary")
      ),
    recordReceipt: (
      eventKey: string,
      nowMs: number,
      source: "primary" | "inbox" = "primary"
    ) => acknowledge(dependencies, eventKey, nowMs, "received", source),
    step: (eventKey: string, nowMs: number) =>
      step(dependencies, eventKey, nowMs),
  };
};

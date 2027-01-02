// Who is who across one watch attempt, from the initial events to the last
// live line. Read from the raw metadata, so an object the decoder rejects is
// held to the same identity as one it reads.
import type { ObjectRef } from "./decode.ts";
import type { Change } from "./watch-event.ts";

// Everything an object has been recorded under. A later event that reaches it
// by name or by uid must carry all of it: anything less could be about another
// object, and acting on it could drop a failure.
interface Held {
  // Where the snapshot keeps it, for as long as it is held.
  readonly key: string;
  readonly name: string | undefined;
  readonly namespace: string | undefined;
  readonly uid: string | undefined;
}

export interface Identities {
  readonly names: Map<string, Held>;
  readonly uids: Map<string, Held>;
}

export const noIdentities = (): Identities => ({
  names: new Map(),
  uids: new Map(),
});

export type Identified =
  // `known` if it was already held before this change.
  | {
      readonly _tag: "object";
      readonly key: string;
      readonly known: boolean;
    }
  // Nothing held for it, and nothing to record.
  | { readonly _tag: "untracked" }
  | { readonly _tag: "refused"; readonly reason: string };

export const NAMELESS = "sent a change that names no object";

const CONFLICT = {
  _tag: "refused",
  reason: "sent two identities for one object",
} as const;

const UNTRACKED = { _tag: "untracked" } as const;

// Objects are named by namespace and name, as the API server names them.
const nameKey = (namespace: string | undefined, name: string) =>
  `name:${namespace ?? ""}/${name}`;

// A nameless record may gain a name, and a recorded namespace never changes;
// a named object's namespace is part of its name, so even its absence counts.
const matches = (held: Held, sent: Omit<Held, "key">) =>
  held.uid === sent.uid &&
  (held.name === undefined
    ? held.namespace === undefined || held.namespace === sent.namespace
    : held.name === sent.name && held.namespace === sent.namespace);

const record = ({ names, uids }: Identities, held: Held): void => {
  if (held.name !== undefined) {
    names.set(nameKey(held.namespace, held.name), held);
  }
  if (held.uid !== undefined) {
    uids.set(held.uid, held);
  }
};

const release = ({ names, uids }: Identities, held: Held): void => {
  if (held.name !== undefined) {
    names.delete(nameKey(held.namespace, held.name));
  }
  if (held.uid !== undefined) {
    uids.delete(held.uid);
  }
};

const fieldsOf = (ref: ObjectRef): Omit<Held, "key"> => ({
  name: ref.name || undefined,
  namespace: ref.namespace || undefined,
  uid: ref.uid || undefined,
});

// The record a change reaches, by name or uid, if it carries all of it.
const reached = (
  { names, uids }: Identities,
  sent: Omit<Held, "key">
): Held | typeof CONFLICT | undefined => {
  const named =
    sent.name === undefined
      ? undefined
      : names.get(nameKey(sent.namespace, sent.name));
  const owned = sent.uid === undefined ? undefined : uids.get(sent.uid);
  const held = named ?? owned;
  return (named && owned && named !== owned) || (held && !matches(held, sent))
    ? CONFLICT
    : held;
};

const deleted = (
  identities: Identities,
  sent: Omit<Held, "key">,
  held: Held | undefined
): Identified => {
  if (sent.name === undefined && sent.uid === undefined) {
    return { _tag: "refused", reason: NAMELESS };
  }
  if (held === undefined) {
    return UNTRACKED;
  }
  // Without a uid a delete proves nothing, so the object stays held.
  if (sent.uid !== undefined) {
    release(identities, held);
  }
  return { _tag: "object", key: held.key, known: true };
};

export const identify = <A>(
  identities: Identities,
  { ref, type }: Change<A>
): Identified => {
  const sent = fieldsOf(ref);
  const held = reached(identities, sent);
  if (held && "_tag" in held) {
    return held;
  }
  if (type === "DELETED") {
    return deleted(identities, sent, held);
  }
  const key =
    held?.key ??
    (sent.name === undefined
      ? sent.uid && `uid:${sent.uid}`
      : nameKey(sent.namespace, sent.name));
  if (key === undefined) {
    return UNTRACKED;
  }
  record(identities, {
    key,
    name: sent.name ?? held?.name,
    namespace: held?.namespace ?? sent.namespace,
    uid: sent.uid,
  });
  return { _tag: "object", key, known: held !== undefined };
};

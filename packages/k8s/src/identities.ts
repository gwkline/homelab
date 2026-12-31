// Who is who across one watch attempt, from the initial events to the last
// live line. Read from the raw metadata, so an object the decoder rejects is
// held to the same identity as one it reads.
import type { Change } from "./watch-event.ts";

// A name keeps one uid and a uid one name until a delete releases both.
export interface Identities {
  readonly uids: Map<string, string | undefined>;
  readonly owners: Map<string, string>;
}

export const noIdentities = (): Identities => ({
  owners: new Map(),
  uids: new Map(),
});

const release = (
  { uids, owners }: Identities,
  key: string,
  uid: string | undefined
): void => {
  uids.delete(key);
  if (uid !== undefined) {
    owners.delete(uid);
  }
};

// A live change that names no object is left to the fold, which finds it by
// uid; a deletion still frees the name that uid held.
export const releaseUnnamed = <A>(
  identities: Identities,
  { ref, type }: Change<A>
): void => {
  const key = ref.uid ? identities.owners.get(ref.uid) : undefined;
  if (type === "DELETED" && key !== undefined) {
    release(identities, key, ref.uid);
  }
};

// Objects are keyed by namespace and name, as the API server keys them. A
// nameless one can only be added, and only if its uid tells it apart.
const keyOf = <A>({ ref, type }: Change<A>): string | undefined => {
  if (ref.name) {
    return `name:${ref.namespace ?? ""}/${ref.name}`;
  }
  return type === "ADDED" && ref.uid ? `uid:${ref.uid}` : undefined;
};

export type Identified =
  | { readonly _tag: "object"; readonly key: string }
  | { readonly _tag: "unnamed" }
  | { readonly _tag: "conflict" };

export const CONFLICT = "sent two identities for one object";

export const identify = <A>(
  identities: Identities,
  change: Change<A>
): Identified => {
  const key = keyOf(change);
  if (key === undefined) {
    return { _tag: "unnamed" };
  }
  const { uids, owners } = identities;
  const uid = change.ref.uid || undefined;
  const owner = uid === undefined ? undefined : owners.get(uid);
  if (
    (uids.has(key) && uids.get(key) !== uid) ||
    (owner !== undefined && owner !== key)
  ) {
    return { _tag: "conflict" };
  }
  if (change.type === "DELETED") {
    release(identities, key, uid);
  } else {
    uids.set(key, uid);
    if (uid !== undefined) {
      owners.set(uid, key);
    }
  }
  return { _tag: "object", key };
};

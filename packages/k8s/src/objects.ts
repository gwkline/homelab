// The objects one watch holds, each with the identity it was sent under, so
// that rows nothing has confirmed yet can be laid over rows something had.
import { Option } from "effect";

import type { ObjectRef } from "./decode.ts";
import type { Change } from "./watch-event.ts";

export type Objects<A> = Map<
  string | symbol,
  { readonly ref: ObjectRef; readonly value: A }
>;

// `key` is where the object is held; a change that names nothing has none, and
// only a kind that reads an unreadable object as a row keeps one.
export const applyChange = <A>(
  objects: Objects<A>,
  key: string | undefined,
  { ref, type, value }: Change<A>
): void => {
  if (type === "DELETED") {
    if (key !== undefined && ref.uid) {
      objects.delete(key);
    }
  } else if (Option.isSome(value)) {
    objects.set(key ?? Symbol("nameless"), { ref, value: value.value });
  }
};

export const valuesOf = <A>(objects: Objects<A>): A[] =>
  [...objects.values()].map(({ value }) => value);

// Whether the newer object is the one the older row is about, or has taken its
// name, which the API server gives to one object at a time.
const supersedes = (newer: ObjectRef, older: ObjectRef): boolean =>
  older.name
    ? newer.name === older.name && newer.namespace === older.namespace
    : Boolean(older.uid) &&
      newer.uid === older.uid &&
      (!older.namespace || newer.namespace === older.namespace);

// A frame nothing has vouched for adds to and updates confirmed rows. It never
// removes one: an object missing from it is not proof that the object is gone.
export const overConfirmed = <A>(
  confirmed: Objects<A>,
  shown: Objects<A>
): A[] => {
  const newer = [...shown.values()];
  const kept = [...confirmed.values()].filter(
    (old) => !newer.some(({ ref }) => supersedes(ref, old.ref))
  );
  return [...kept.map(({ value }) => value), ...valuesOf(shown)];
};

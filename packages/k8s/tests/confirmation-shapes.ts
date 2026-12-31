// Every shape a watch line can take, and which of them meet the rule.
import { Schema } from "effect";

export const clusterScoped = new Set(["namespaces", "nodes"]);

const identity = (slot: number, namespace = "ns") => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  generation: 1,
  name: `object-${slot}`,
  namespace,
  uid: `uid-${slot}`,
});

// As the server names it: a cluster-scoped object has no namespace.
export const named = (label: string, slot: number) => {
  const own = identity(slot);
  return {
    ...own,
    namespace: clusterScoped.has(label) ? undefined : own.namespace,
  };
};

const Field = Schema.Literals(["ok", "missing", "blank", "other"]);
export const Shape = Schema.Struct({
  name: Field,
  namespace: Field,
  slot: Schema.Literals([0, 1, 2]),
  type: Schema.Literals([
    "ADDED",
    "MODIFIED",
    "DELETED",
    "BOOKMARK",
    "UNKNOWN",
    "EMPTY",
    "END",
  ]),
  uid: Field,
  version: Field,
});
export type Shape = typeof Shape.Type;

const field = (kind: typeof Field.Type, ok: string) => {
  if (kind === "missing") {
    return;
  }
  if (kind === "blank") {
    return " ";
  }
  return kind === "ok" ? ok : "other";
};

export const lineOf = (shape: Shape, body: object, label: string) => {
  const { slot, type } = shape;
  const resourceVersion = field(shape.version, "2");
  if (type === "EMPTY" || type === "END") {
    return {};
  }
  if (type === "BOOKMARK") {
    return { object: { metadata: { resourceVersion } }, type };
  }
  const own = identity(slot);
  return {
    object: {
      ...body,
      metadata: {
        ...own,
        name: field(shape.name, own.name),
        namespace:
          shape.namespace === "ok"
            ? named(label, slot).namespace
            : field(shape.namespace, own.namespace),
        resourceVersion,
        uid: field(shape.uid, own.uid),
      },
    },
    type,
  };
};

// The rule, restated: `held` is what the current list holds.
export const vouches = (
  shape: Shape,
  label: string,
  held: readonly number[]
) => {
  const versioned = shape.version === "ok" || shape.version === "other";
  const present = (kind: typeof Field.Type) =>
    kind === "ok" || kind === "other";
  const whole =
    present(shape.name) &&
    present(shape.uid) &&
    (clusterScoped.has(label) || present(shape.namespace));
  switch (shape.type) {
    case "BOOKMARK": {
      return versioned;
    }
    case "ADDED":
    case "MODIFIED": {
      return versioned && whole;
    }
    case "DELETED": {
      return (
        held.includes(shape.slot) &&
        shape.name === "ok" &&
        shape.uid === "ok" &&
        (shape.namespace === "ok" ||
          (clusterScoped.has(label) && shape.namespace === "missing"))
      );
    }
    default: {
      return false;
    }
  }
};

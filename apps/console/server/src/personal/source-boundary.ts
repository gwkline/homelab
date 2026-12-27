import { Option, Schema } from "effect";

const messages = {
  invalid_item: "The personal item is invalid.",
  legacy_scope: "Existing sources are not allowed on the personal desk.",
  missing_scope: "A personal source scope is required.",
  mixed_scope: "Mixed sources are not allowed on the personal desk.",
  unavailable: "The personal desk is unavailable.",
  unknown_scope: "The personal source scope is not allowed.",
} as const;

type Rejection = keyof typeof messages;

const reject = (code: Rejection) => ({
  code,
  message: messages[code],
  ok: false as const,
});

const legacyScopes = new Set([
  "legacy",
  "legacy-mail",
  "knowledge",
  "immich",
  "cluster",
  "feeds",
  "console-feeds",
  "events",
  "logs",
  "jobs",
]);

const scopeOf = (input: unknown): unknown => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return input;
  }
  const field = Object.getOwnPropertyDescriptor(input, "sourceScope");
  return field && !("value" in field) ? input : field?.value;
};

export const admitPersonalSourceScope = (input: unknown) => {
  // slop: an untrusted object can throw while its own properties are inspected
  try {
    const scope = scopeOf(input);
    if (scope === "manual") {
      return { ok: true as const, scope };
    }
    if (
      scope === undefined ||
      scope === null ||
      (typeof scope === "string" && scope.trim() === "")
    ) {
      return reject("missing_scope");
    }
    if (Array.isArray(scope)) {
      return reject("mixed_scope");
    }
    if (typeof scope === "string") {
      const name = scope.trim().toLowerCase();
      if (name === "mixed" || name === "shared" || /[+,;|/]/u.test(name)) {
        return reject("mixed_scope");
      }
      if (legacyScopes.has(name)) {
        return reject("legacy_scope");
      }
    }
    return reject("unknown_scope");
  } catch {
    return reject("unknown_scope");
  }
};

interface SourceCallbacks<T> {
  readonly adapter?: () => void;
  readonly fetch?: () => void;
  readonly index?: () => void;
  readonly log?: () => void;
  readonly store: () => T;
}

export const guardPersonalSourceBoundary = <T>(
  input: unknown,
  deps: SourceCallbacks<T>
) => {
  const admission = admitPersonalSourceScope(input);
  if (!admission.ok) {
    return admission;
  }
  // slop: callback exceptions may contain private data and cannot escape
  try {
    deps.adapter?.();
    deps.index?.();
    deps.fetch?.();
    deps.log?.();
    return { ok: true as const, value: deps.store() };
  } catch {
    return reject("unavailable");
  }
};

export const decodePersonalItemRequest = <
  S extends Schema.ConstraintDecoder<unknown>,
>(
  schema: S,
  input: unknown
) => {
  // slop: decoding arbitrary objects may throw in addition to normal validation
  try {
    const value = Schema.decodeUnknownOption(schema, {
      onExcessProperty: "error",
    })(input);
    return Option.isSome(value)
      ? { ok: true as const, value: value.value }
      : reject("invalid_item");
  } catch {
    return reject("invalid_item");
  }
};

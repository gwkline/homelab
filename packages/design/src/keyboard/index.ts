// The keyboard layer: a registry of readable key declarations in, one
// typed message per match out. The kit owns the listener and the sequence
// timing; this module only turns the caller's vocabulary into the kit's
// rows and proves every declaration is concrete before anything listens.
import { Result } from "effect";
import type { Subscription } from "effect/ui";
import type { HtmlKeyboard } from "effect/ui/html";
import { HtmlSubscription } from "effect/ui/html";

// One row of the registry: the key as the caller writes it, and the words
// the help overlay shows beside it. The layer never reads the description;
// it exists so the overlay and the binding always travel together.
export interface KeyboardShortcut {
  readonly description: string;
  readonly key: string;
}

// The kit's modifier guards, with `mod` kept apart because it means
// "either ctrl or meta, never both".
type ModifierName = "alt" | "ctrl" | "meta" | "mod" | "shift";

interface Modifiers {
  readonly alt?: true;
  readonly ctrl?: true;
  readonly meta?: true;
  readonly mod?: true;
  readonly shift?: true;
}

interface ParsedShortcut {
  readonly keys: readonly [string, ...string[]];
  readonly modifiers: ReadonlySet<ModifierName>;
}

// A key token must be something a browser reports in `KeyboardEvent.key`:
// one character, or one of the named keys. A longer word is a typo, not a
// shortcut, and is rejected before it can become a listener that never fires.
const namedKeys: ReadonlySet<string> = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "Delete",
  "End",
  "Enter",
  "Escape",
  "Home",
  "Insert",
  "PageDown",
  "PageUp",
  "Space",
  "Tab",
]);

const modifierOf = (token: string): ModifierName | undefined => {
  switch (token) {
    case "alt": {
      return "alt";
    }
    case "control":
    case "ctrl": {
      return "ctrl";
    }
    case "meta": {
      return "meta";
    }
    case "mod": {
      return "mod";
    }
    case "shift": {
      return "shift";
    }
    default: {
      return undefined;
    }
  }
};

const isKey = (token: string): boolean =>
  token.length === 1 || namedKeys.has(token);

const modifiersOf = (
  raw: string,
  tokens: readonly string[]
): Result.Result<ReadonlySet<ModifierName>, string> => {
  const modifiers = new Set<ModifierName>();
  for (const token of tokens) {
    const modifier = modifierOf(token);
    if (modifier !== undefined) {
      modifiers.add(modifier);
    }
  }
  if (
    modifiers.has("mod") &&
    (modifiers.has("ctrl") || modifiers.has("meta"))
  ) {
    return Result.fail(
      `The shortcut "${raw}" combines mod with ctrl or meta; mod already means one of them.`
    );
  }
  return Result.succeed(modifiers);
};

const keysOf = (
  raw: string,
  tokens: readonly string[]
): Result.Result<readonly [string, ...string[]], string> => {
  const keys = tokens.filter((token) => modifierOf(token) === undefined);
  const unknown = keys.find((key) => !isKey(key));
  if (unknown !== undefined) {
    return Result.fail(
      `The shortcut "${raw}" names "${unknown}", which the kit cannot bind.`
    );
  }
  const [first, ...rest] = keys;
  if (first === undefined) {
    return Result.fail(`The shortcut "${raw}" names modifiers but no key.`);
  }
  return Result.succeed([first, ...rest]);
};

const parseShortcut = (raw: string): Result.Result<ParsedShortcut, string> => {
  const tokens = raw.trim() === "" ? [] : raw.trim().split(/\s+/u);
  const modifiers = modifiersOf(raw, tokens);
  if (Result.isFailure(modifiers)) {
    return Result.fail(modifiers.failure);
  }
  const keys = keysOf(raw, tokens);
  if (Result.isFailure(keys)) {
    return Result.fail(keys.failure);
  }
  return Result.succeed({ keys: keys.success, modifiers: modifiers.success });
};

const guardsOf = (modifiers: ReadonlySet<ModifierName>): Modifiers => ({
  ...(modifiers.has("alt") ? { alt: true } : {}),
  ...(modifiers.has("ctrl") ? { ctrl: true } : {}),
  ...(modifiers.has("meta") ? { meta: true } : {}),
  ...(modifiers.has("mod") ? { mod: true } : {}),
  ...(modifiers.has("shift") ? { shift: true } : {}),
});

const modifierOrder: readonly ModifierName[] = [
  "alt",
  "ctrl",
  "meta",
  "mod",
  "shift",
];

// Two declarations that canonicalise the same would fight over one press;
// the second could never fire, so it is rejected rather than shadowed.
const signatureOf = (parsed: ParsedShortcut): string =>
  `${modifierOrder.filter((modifier) => parsed.modifiers.has(modifier)).join("+")}|${parsed.keys.join(" ")}`;

// A declaration the kit cannot bind must stop construction. `Result`
// carries the reason so the failure is a named Error, not a silent no-op.
const orFail = <A>(result: Result.Result<A, string>): A =>
  Result.getOrThrowWith(result, (failure) => new Error(failure));

const unbindable = (message: string): never => orFail(Result.fail(message));

// Binds a registry to one typed message per match. The match carries the
// caller's own key text, so the page switches on exactly what it declared
// and decides what the shortcut means; the layer never navigates.
export const bindShortcuts = <M>(
  registry: readonly KeyboardShortcut[],
  onPress: (key: string) => M
): Subscription.Subscription<M> => {
  const entries = registry.map((shortcut) => {
    const parsed = orFail(parseShortcut(shortcut.key));
    return { parsed, shortcut, signature: signatureOf(parsed) };
  });
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.signature)) {
      unbindable(`The shortcut "${entry.shortcut.key}" is declared twice.`);
    }
    seen.add(entry.signature);
  }
  const rows = entries.map(
    ({
      parsed,
      shortcut,
    }): HtmlKeyboard.Shortcut<M> | HtmlKeyboard.Sequence<M> => {
      const message = onPress(shortcut.key);
      const guards = guardsOf(parsed.modifiers);
      const [first] = parsed.keys;
      return parsed.keys.length === 1
        ? { key: first, message, ...guards }
        : { keys: parsed.keys, message, ...guards };
    }
  );
  return HtmlSubscription.keySequences(rows);
};

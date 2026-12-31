import type { Duration, Effect } from "effect";

import type { KubernetesError } from "./errors.ts";

// One resource kind: the path the list-and-watch runs against and the
// decoder that turns one API object into the domain projection. This is
// the whole registration surface — adding a kind to the console is one
// file exporting a KindSpec and registering it, nothing else.
export interface KindSpec<A> {
  readonly decode: (json: unknown) => Effect.Effect<A, KubernetesError>;
  readonly name: string;
  readonly path: string;
  // For a decoder that never fails: whether it read the object itself.
  readonly readable?: (json: unknown) => boolean;
  readonly pollInterval?: Duration.Input;
}

// KindSpec is covariant in its decoded type (an Effect<A> widens to an
// Effect<unknown>), so the registered map holds the widened form
// without a cast; each kind still serves its own typed spec directly.
const specs = new Map<string, KindSpec<unknown>>();

// Registers a kind. A second registration under the same name refuses:
// silently taking the last one would ship a fold fed by the wrong
// decoder. Refusal is a loud startup failure, not an Effect error,
// because a duplicate is a programming bug in this process's own
// wiring, never a runtime condition to recover from.
export const registerKind = <A>(spec: KindSpec<A>): void => {
  if (specs.has(spec.name)) {
    // slop: duplicate registration is a wiring bug, not recoverable
    throw new Error(`a kind named ${spec.name} is already registered`);
  }
  specs.set(spec.name, spec);
};

// The registered kinds, named; a fold that lists them all renders the
// full set without knowing them in advance.
export const registeredKinds = (): readonly string[] => [...specs.keys()];

// The kind a caller asked for, or null: an unregistered name is a typed
// absence, never a registry of guesses.
export const kindFor = (name: string): KindSpec<unknown> | null =>
  specs.get(name) ?? null;

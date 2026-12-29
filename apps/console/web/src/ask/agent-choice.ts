import { Profile } from "@homelab/api/hermes-agent";
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

const storageKey = (profile?: Profile) =>
  `console.hermes-agent.${profile ?? "selection"}`;

export const readAgentChoice = (profile?: Profile) => {
  // slop: The browser storage adapter handles blocked access before initializing Chat.
  try {
    return localStorage.getItem(storageKey(profile));
  } catch {
    return null;
  }
};

export class SaveAgentChoice extends Command.Service<SaveAgentChoice>()(
  "ask/SaveAgentChoice",
  {
    args: { slot: Schema.optional(Profile), value: Schema.String },
    success: Schema.Void,
  }
) {
  static readonly layer = this.toLayer(({ slot, value }) =>
    Effect.try({
      catch: () => null,
      try: () => localStorage.setItem(storageKey(slot), value),
    }).pipe(Effect.ignore)
  );
}

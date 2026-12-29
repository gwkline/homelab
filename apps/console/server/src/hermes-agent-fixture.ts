import { randomUUID } from "node:crypto";

import type {
  Conversation,
  Profile,
  SendRequest,
} from "@homelab/api/hermes-agent";
import { profileNames } from "@homelab/api/hermes-agent";

const newProfile = () => ({
  available: true,
  requests: new Map<string, SendRequest & { created: string }>(),
  sessions: new Map<string, Conversation>(),
});

export const makeAgentFixture = () => {
  const state = { default: newProfile(), homelab: newProfile() };

  return {
    history: ({ profile, sessionId }: Omit<Conversation, "turns">) => {
      const { available, sessions } = state[profile];
      return available ? (sessions.get(sessionId) ?? 404) : 503;
    },
    profiles: () =>
      profileNames.map((profile) => ({
        available: state[profile].available,
        backend: "fixture" as const,
        profile,
      })),
    send: (input: SendRequest) => {
      const { profile, requestId, sessionId, text } = input;
      const { available, requests, sessions } = state[profile];
      if (!available) {
        return 503;
      }
      const prior = requests.get(requestId);
      if (prior) {
        return prior.sessionId === sessionId && prior.text === text
          ? (sessions.get(prior.created) ?? 404)
          : 409;
      }
      const previous = sessionId === null ? null : sessions.get(sessionId);
      if (previous === undefined) {
        return 404;
      }
      const id = sessionId ?? randomUUID();
      const turns = previous?.turns ?? [];
      const conversation = {
        profile,
        sessionId: id,
        turns: [
          ...turns,
          {
            answer: `Synthetic ${profile} reply ${turns.length + 1}.`,
            question: text,
          },
        ],
      };
      sessions.set(id, conversation);
      requests.set(requestId, { ...input, created: id });
      return conversation;
    },
    setAvailable: (profile: Profile, value: boolean) => {
      state[profile].available = value;
    },
  };
};

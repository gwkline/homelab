import {
  Conversation,
  HistoryRequest,
  Profile,
  SendRequest,
} from "@homelab/api/hermes-agent";
import type { Profiles } from "@homelab/api/hermes-agent";
import { Schema } from "effect";

import type { Reading } from "../data/reading.ts";
import type { HistoryResult } from "./agent-history.ts";

const Pending = Schema.Struct({
  draft: Schema.String,
  input: SendRequest,
  phase: Schema.Literals(["sending", "retry"]),
});

export const AgentState = Schema.Struct({
  conversation: Schema.NullOr(Conversation),
  draft: Schema.String,
  pending: Schema.NullOr(Pending),
  rejectedDraft: Schema.NullOr(Schema.String),
  rejectedText: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(HistoryRequest.fields.sessionId),
});
export type AgentState = typeof AgentState.Type;

export const parseProfile = Schema.decodeUnknownOption(Profile);
const isSessionId = Schema.is(HistoryRequest.fields.sessionId);
export const initialAgentState = (saved: string | null): AgentState => ({
  conversation: null,
  draft: "",
  pending: null,
  rejectedDraft: null,
  rejectedText: null,
  sessionId: isSessionId(saved) ? saved : null,
});

export const selectedAgent = (
  selection: Profile | null,
  profiles: typeof Profiles.Type | "denied" | null
) => (profiles === "denied" ? null : selection);

export const latestConversation = (
  snapshot: Conversation | null,
  history: Conversation | null
) =>
  history !== null &&
  (snapshot === null ||
    (history.profile === snapshot.profile &&
      history.sessionId === snapshot.sessionId &&
      history.turns.length >= snapshot.turns.length))
    ? history
    : snapshot;

export const readAgentConversation = (
  profile: Profile,
  { conversation, sessionId }: AgentState,
  history: Reading<HistoryResult | null>
): Reading<Conversation> => {
  const snapshot =
    conversation?.profile === profile && conversation.sessionId === sessionId
      ? conversation
      : null;
  const result = history.data;
  if (result?.profile !== profile || result.sessionId !== sessionId) {
    return {
      ...history,
      data: snapshot,
      state: history.state === "down" ? "down" : "connecting",
    };
  }
  return {
    ...history,
    data:
      history.state === "live" && result.conversation === null
        ? null
        : latestConversation(snapshot, result.conversation),
  };
};

export const changeAgentDraft = (state: AgentState, draft: string) => ({
  ...state,
  draft,
  rejectedText: draft.trim() || state.rejectedDraft ? state.rejectedText : null,
});

export const resolveRejectedDraft = (state: AgentState, restore: boolean) =>
  state.rejectedDraft === null
    ? state
    : {
        ...state,
        draft: restore ? state.rejectedDraft : state.draft,
        rejectedDraft: null,
        rejectedText: restore ? state.rejectedText : null,
      };

export const canSendAgentDraft = ({
  draft,
  pending,
  rejectedDraft,
  rejectedText,
}: AgentState) =>
  pending === null &&
  rejectedDraft === null &&
  draft.trim() !== "" &&
  draft.trim() !== rejectedText;

export const prepareSend = (
  state: AgentState,
  profile: Profile,
  retry: boolean,
  requestId: () => string
): AgentState => {
  if (retry) {
    return state.pending?.phase === "retry"
      ? { ...state, pending: { ...state.pending, phase: "sending" } }
      : state;
  }
  if (!canSendAgentDraft(state)) {
    return state;
  }
  return {
    ...state,
    draft: "",
    pending: {
      draft: state.draft,
      input: {
        profile,
        requestId: requestId(),
        sessionId: state.sessionId,
        text: state.draft.trim(),
      },
      phase: "sending",
    },
    rejectedText: null,
  };
};

export const finishSend = (
  state: AgentState,
  requestId: string,
  result: Conversation | number
): AgentState => {
  if (
    state.pending?.phase !== "sending" ||
    state.pending.input.requestId !== requestId
  ) {
    return state;
  }
  if (typeof result !== "number") {
    return {
      ...state,
      conversation: result,
      pending: null,
      sessionId: result.sessionId,
    };
  }
  const nextDraft = state.draft.trim();
  return result >= 500
    ? { ...state, pending: { ...state.pending, phase: "retry" } }
    : {
        ...state,
        draft: nextDraft ? state.draft : state.pending.draft,
        pending: null,
        rejectedDraft:
          nextDraft && nextDraft !== state.pending.input.text
            ? state.pending.draft
            : null,
        rejectedText: state.pending.input.text,
      };
};

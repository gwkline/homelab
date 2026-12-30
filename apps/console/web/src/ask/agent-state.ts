import {
  Conversation,
  HistoryRequest,
  Profile,
  SendRequest,
} from "@homelab/api/hermes-agent";
import type { Profiles } from "@homelab/api/hermes-agent";
import { Schema } from "effect";

const Pending = Schema.Struct({
  draft: Schema.String,
  input: SendRequest,
  phase: Schema.Literals(["sending", "retry"]),
});

export const AgentState = Schema.Struct({
  conversation: Schema.NullOr(Conversation),
  draft: Schema.String,
  pending: Schema.NullOr(Pending),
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

export const changeAgentDraft = (state: AgentState, draft: string) => ({
  ...state,
  draft,
  rejectedText: draft.trim() ? state.rejectedText : null,
});

export const canSendAgentDraft = ({
  draft,
  pending,
  rejectedText,
}: AgentState) =>
  pending === null && draft.trim() !== "" && draft.trim() !== rejectedText;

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
  return result >= 500
    ? { ...state, pending: { ...state.pending, phase: "retry" } }
    : {
        ...state,
        draft: state.draft.trim() ? state.draft : state.pending.draft,
        pending: null,
        rejectedText: state.pending.input.text,
      };
};

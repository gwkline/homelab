import {
  Conversation,
  HistoryRequest,
  Profile,
  SendRequest,
} from "@homelab/api/hermes-agent";
import { Schema } from "effect";

const Pending = Schema.Struct({
  input: SendRequest,
  phase: Schema.Literals(["sending", "retry", "failed"]),
});

export const AgentState = Schema.Struct({
  conversation: Schema.NullOr(Conversation),
  draft: Schema.String,
  pending: Schema.NullOr(Pending),
  sessionId: Schema.NullOr(HistoryRequest.fields.sessionId),
});
export type AgentState = typeof AgentState.Type;

export const parseProfile = Schema.decodeUnknownOption(Profile);
const isSessionId = Schema.is(HistoryRequest.fields.sessionId);
export const initialAgentState = (saved: string | null): AgentState => ({
  conversation: null,
  draft: "",
  pending: null,
  sessionId: isSessionId(saved) ? saved : null,
});

export const selectedAgent = (
  selection: Profile | null,
  visible: readonly { profile: Profile }[] | null
) =>
  selection !== null &&
  (visible === null || visible.some(({ profile }) => profile === selection))
    ? selection
    : null;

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
  const text = state.draft.trim();
  if (state.pending || !text) {
    return state;
  }
  return {
    ...state,
    draft: "",
    pending: {
      input: {
        profile,
        requestId: requestId(),
        sessionId: state.sessionId,
        text,
      },
      phase: "sending",
    },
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
  return typeof result === "number"
    ? {
        ...state,
        pending: {
          ...state.pending,
          phase: result >= 500 ? "retry" : "failed",
        },
      }
    : {
        ...state,
        conversation: result,
        pending: null,
        sessionId: result.sessionId,
      };
};

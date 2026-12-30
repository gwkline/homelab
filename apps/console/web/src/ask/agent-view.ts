import type { Conversation, Profile } from "@homelab/api/hermes-agent";
import { Button } from "@homelab/design/Button";
import { PageHeader } from "@homelab/design/PageHeader";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import type { HistoryResult } from "./agent-history.ts";
import { canSendAgentDraft, readAgentConversation } from "./agent-state.ts";
import type { AgentState } from "./agent-state.ts";
import { AskComposer, messages } from "./ask-composer.ts";
import type { ChatPicker } from "./ask-composer.ts";
import { followQuestion } from "./ask-local-view.ts";

const availability = (
  sessionId: string | null,
  history: Reading<Conversation>,
  online: boolean | null
) => {
  if (online === null) {
    return "Unavailable";
  }
  if (!online || history.state === "down") {
    return "Offline";
  }
  if (sessionId !== null && history.data === null) {
    return history.state === "connecting"
      ? "Loading conversation…"
      : "Saved conversation unavailable";
  }
  return "Available";
};

const sendStatus = {
  retry: "Couldn’t confirm the message. Retry when this profile is available.",
  sending: "Sending…",
} as const;

export const agentView = (
  h: Html.H<typeof messages.Type>,
  profile: Profile,
  state: AgentState,
  history: Reading<HistoryResult | null>,
  picker: ReturnType<typeof ChatPicker>,
  online: boolean | null,
  expanded: boolean
) => {
  const active = readAgentConversation(profile, state, history);
  const turns = active.data?.turns ?? [];
  const { pending, rejectedDraft, rejectedText, sessionId } = state;
  const status = availability(sessionId, active, online);
  const ready = status === "Available";
  return h.div.class("ask-page").children(
    PageHeader(h, {
      status: h.span
        .class("ask-mac-status")
        .attr("role", "status")
        .children(`Hermes fixture · ${profile} · ${status}`),
      title: "Chat",
    }),
    h.div.class("ask-scroll").children(
      h.p
        .class("ask-help")
        .children(
          "Persistent agent conversation, not a one-off Hermes task. Use throwaway content only."
        ),
      h.div
        .attrs({ "aria-label": "Agent conversation", role: "log" })
        .class("ask-conversation")
        .onMount(followQuestion({ count: turns.length }))
        .children(
          turns.map(({ answer, question }) =>
            h.div
              .class("ask-exchange")
              .children(
                h.div.class("ask-question").children(h.p.children(question)),
                h.div
                  .class("ask-reply")
                  .children(h.p.class("ask-answer-text").children(answer))
              )
          )
        )
    ),
    h.div.class("ask-footer").children(
      pending && h.p.attr("role", "status").children(sendStatus[pending.phase]),
      rejectedDraft === null
        ? rejectedText !== null &&
            h.p
              .attr("role", "status")
              .children("This message was rejected. Edit or clear your draft.")
        : h.div.children(
            h.p
              .attr("role", "status")
              .children(
                "Your earlier message was rejected. Restore it to replace your current draft, or dismiss it to keep your current draft."
              ),
            Button(h, {
              label: "Restore rejected draft",
              onClick: messages.RejectedDraftResolved({
                profile,
                restore: true,
              }),
              variant: "secondary",
            }),
            Button(h, {
              label: "Dismiss rejected draft",
              onClick: messages.RejectedDraftResolved({
                profile,
                restore: false,
              }),
              variant: "secondary",
            })
          ),
      pending?.phase === "retry" &&
        Button(h, {
          disabled: !ready,
          label: "Retry message",
          onClick: messages.AgentSend({ profile, retry: true }),
          variant: "secondary",
        }),
      AskComposer(h, {
        disabled: !ready || !canSendAgentDraft(state),
        draft: state.draft,
        expanded,
        picker,
        profile,
        submit: messages.AgentSend({ profile, retry: false }),
      })
    )
  );
};

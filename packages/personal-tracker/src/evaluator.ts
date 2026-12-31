import type { CalendarDate } from "./calendar.ts";
import { evaluateItem } from "./decisions.ts";
import type { Candidate } from "./decisions.ts";
import type {
  DecisionCard,
  ProposedReminder,
  TrackerDecisionView,
  TrackerItem,
  TrackerKind,
} from "./types.ts";

const createReminder = (
  card: DecisionCard,
  candidate: Candidate,
  now: string
): ProposedReminder => ({
  eventKey: `tracker:${card.itemId}:${candidate.reason}:${candidate.crossing ?? 0}`,
  itemId: card.itemId,
  kind: card.kind,
  manualNextStep: card.manualNextStep,
  opaqueRef: card.itemId,
  outgoingAction: "none",
  proposedAt: candidate.proposedAt ?? now,
  reason: candidate.reason,
});

export const evaluate = (
  items: readonly TrackerItem[],
  today: CalendarDate,
  now: string
): TrackerDecisionView => {
  const sections: Record<TrackerKind, DecisionCard[]> = {
    price_watch: [],
    refund: [],
    renewal: [],
    return_cutoff: [],
    warranty: [],
  };
  const proposedReminders: ProposedReminder[] = [];
  for (const item of items) {
    const { card, candidate } = evaluateItem(item, today, now);
    if (
      card.kind === "refund" &&
      (card.status === "closed" ||
        card.refundVerification === "owner_confirmed")
    ) {
      continue;
    }
    sections[card.kind].push(card);
    if (card.status === "open" && candidate !== undefined) {
      proposedReminders.push(createReminder(card, candidate, now));
    }
  }
  return {
    outgoingActionsCount: 0,
    outstandingRefunds: sections.refund,
    priceWatches: sections.price_watch,
    proposedReminders,
    renewals: sections.renewal,
    returnCutoffs: sections.return_cutoff,
    warranties: sections.warranty,
  };
};

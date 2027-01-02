import { Panel } from "@homelab/design/Panel";
import { StatusBadge } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { words } from "./records-view.ts";
import { moneyLabel } from "./tracker-forms.ts";
import { decisionGroups } from "./tracker-model.ts";
import type { Card, Message, TrackerData } from "./tracker-model.ts";

type H = Html.H<Message>;

const urgencyTone = {
  due: "warn",
  inactive: "neutral",
  overdue: "warn",
  target_reached: "info",
  unknown: "unknown",
  upcoming: "neutral",
} as const;

const warnings: Readonly<Record<string, string>> = {
  currency_mismatch: "Price currencies do not match",
  missing_evidence: "No evidence recorded",
  missing_notice_date: "Notice date not set",
  missing_refund_date: "Expected refund date not set",
  missing_renewal_date: "Renewal date not set",
  missing_return_cutoff: "Return cutoff not set",
  missing_warranty_expiry: "Warranty expiry not set",
  notice_after_renewal: "Notice date is after renewal",
  unverified_overdue: "Refund overdue and not confirmed",
};
const warningLabel = (warning: string) => warnings[warning] ?? words(warning);

const DecisionRow = (h: H, card: Card) =>
  h.li
    .key(card.itemId)
    .class("personal-item")
    .children(
      h.div
        .class("personal-actions")
        .children(
          h.strong.children(card.title),
          StatusBadge(h, urgencyTone[card.urgency], words(card.urgency)),
          card.status === "snoozed" ? StatusBadge(h, "info", "Snoozed") : null
        ),
      h.p.children(card.manualNextStep),
      h.div
        .class("personal-meta")
        .children(
          card.effectiveDate === undefined
            ? null
            : h.span.children(`Decision date: ${card.effectiveDate}`),
          card.noticeDate === undefined
            ? null
            : h.span.children(`Notice: ${card.noticeDate}`),
          card.renewalDate === undefined
            ? null
            : h.span.children(`Renewal: ${card.renewalDate}`),
          card.targetPrice === undefined
            ? null
            : h.span.children(`Target: ${moneyLabel(card.targetPrice)}`),
          card.observedPrice === undefined
            ? null
            : h.span.children(`Observed: ${moneyLabel(card.observedPrice)}`),
          card.expectedRefund === undefined
            ? null
            : h.span.children(`Expected: ${moneyLabel(card.expectedRefund)}`),
          card.refundVerification === undefined
            ? null
            : h.span.children(words(card.refundVerification))
        ),
      card.warnings.length === 0
        ? null
        : h.p
            .class("personal-meta")
            .children(card.warnings.map(warningLabel).join(" · "))
    );

export const DecisionsView = (h: H, { decisions, items }: TrackerData) => {
  const titles = new Map(items.map(({ id, details }) => [id, details.title]));
  return h.div.class("personal-desk").children(
    h.div.class("personal-decision-groups").children(
      decisionGroups.map(([key, title]) =>
        Panel(h, {
          children:
            decisions[key].length === 0
              ? h.p
                  .class("personal-meta")
                  .children("No items in this category.")
              : h.ul
                  .class("personal-items")
                  .children(decisions[key].map((card) => DecisionRow(h, card))),
          title,
        })
      )
    ),
    Panel(h, {
      children: h.div.class("personal-list").children(
        h.p.children(
          "Proposals for review only. This screen does not send reminders externally."
        ),
        decisions.proposedReminders.length === 0
          ? h.p.class("personal-meta").children("No reminder proposals.")
          : h.ul.class("personal-items").children(
              decisions.proposedReminders.map((reminder) =>
                h.li
                  .key(reminder.eventKey)
                  .class("personal-item")
                  .children(
                    h.strong.children(
                      `${titles.get(reminder.itemId) ?? "Tracker item"} · ${words(reminder.reason)}`
                    ),
                    h.p.children(reminder.manualNextStep),
                    h.p
                      .class("personal-meta")
                      .children(`Proposed ${reminder.proposedAt}`)
                  )
              )
            )
      ),
      title: "Reminder proposals",
    })
  );
};

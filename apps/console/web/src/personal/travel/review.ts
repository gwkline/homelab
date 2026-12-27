import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { evidenceProblem } from "@homelab/domain/travel";
import { preparationDate } from "@homelab/domain/travel-dates";
import type { Commitment } from "@homelab/domain/travel-schema";
import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

import { run } from "./fields.ts";
import type { TravelModel, View } from "./fields.ts";
import { rejectionText } from "./text.ts";

// The pressed button leaves with the old status; keep keyboard review in place.
const focusDecision = Mount.make("FocusDecision", {}, (node: HTMLElement) =>
  Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop))
);

const statusText = {
  accepted: "Confirmed",
  cancelled: "Cancelled",
  proposed: "Proposed, not yet a commitment",
  rejected: "Rejected",
};

const card = (h: View, model: TravelModel, commitment: Commitment) => {
  const { travel } = model;
  const item = travel.items.find((entry) => entry.id === commitment.itemId);
  const reference = travel.references.find(
    (entry) => entry.id === commitment.referenceId
  );
  const title = item?.title ?? "Unknown item";
  const proposed = commitment.status === "proposed";
  const problem = evidenceProblem(travel, commitment);
  const due =
    proposed && travel.trip !== null && item !== undefined
      ? `Suggested due ${preparationDate(travel.trip, item.leadDays)}`
      : commitment.dueOn && `Due ${commitment.dueOn}`;
  const late =
    commitment.status === "accepted" &&
    commitment.dueOn !== null &&
    travel.trip !== null &&
    commitment.dueOn > travel.trip.departure.local.slice(0, 10);
  const decide = (type: "Accept" | "Reject" | "Cancel") =>
    run(model, { commitmentId: commitment.id, type });
  return h.li.key(commitment.id).children(
    h.strong.children(title),
    h.span
      .key(commitment.status)
      .attr("tabindex", "-1")
      .onMount(focusDecision({}))
      .children(`${title}: ${statusText[commitment.status]}`),
    due ? h.span.children(due) : null,
    h.span
      .class("travel-muted")
      .children(
        reference === undefined
          ? "Evidence: none"
          : `Evidence: ${reference.ref}, version ${commitment.referenceVersion}`
      ),
    problem !== null && (proposed || commitment.status === "accepted")
      ? h.span.class("travel-warning").children(rejectionText[problem])
      : null,
    late
      ? h.span
          .class("travel-warning")
          .children("Confirmed deadline is now after departure.")
      : null,
    h.div
      .key(`actions-${commitment.status}`)
      .class("travel-actions")
      .children(
        proposed
          ? [
              Button(h, {
                disabled: problem !== null,
                label: `Accept: ${title}`,
                onClick: decide("Accept"),
                variant: "primary",
              }),
              Button(h, {
                label: `Reject: ${title}`,
                onClick: decide("Reject"),
              }),
            ]
          : null,
        commitment.status === "accepted"
          ? Button(h, {
              label: `Cancel commitment: ${title}`,
              onClick: decide("Cancel"),
            })
          : null
      )
  );
};

export const commitments = (h: View, model: TravelModel) =>
  h.section.attr("aria-label", "Commitments").children(
    h.h2.children("Commitments"),
    model.travel.commitments.length === 0
      ? EmptyState(h, {
          icon: "inbox",
          reason:
            "No commitments. A suggestion becomes one only when you propose and accept it.",
        })
      : h.ul
          .class("travel-list")
          .children(
            model.travel.commitments.map((entry) => card(h, model, entry))
          )
  );

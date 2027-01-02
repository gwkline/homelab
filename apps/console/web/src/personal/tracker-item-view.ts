import { Button } from "@homelab/design/Button";
import { StatusBadge } from "@homelab/design/Status";
import type { TrackerItem } from "@homelab/personal-tracker/types";
import type { Html } from "effect/ui/html";

import type { Mutation } from "./records-client.ts";
import { field, RecordForm, words } from "./records-view.ts";
import { trackerMutations } from "./tracker-client.ts";
import {
  dateFields,
  datePatch,
  evidenceField,
  kindLabels,
  manualEvidence,
  moneyFields,
  moneyFrom,
  moneyLabel,
  storedDates,
} from "./tracker-forms.ts";
import { Message } from "./tracker-model.ts";
import type { Model } from "./tracker-model.ts";

type H = Html.H<Message>;
const request = (mutation: Mutation) => Message.MutationRequested({ mutation });
const editAction = (key: string, value: string) =>
  Message.ActionEdited({ field: key, value });

const ObservationForm = (h: H, id: string, model: Model, canWrite: boolean) =>
  RecordForm(h, {
    busy: !canWrite,
    fields: [
      ...moneyFields("Observed price (minor units, e.g. cents)"),
      evidenceField,
    ],
    label: "Record price observation",
    onEdit: editAction,
    onSubmit: () => {
      const price = moneyFrom(model.action);
      const label = field(model.action, "evidence");
      if (price === null || !label) {
        return Message.Invalid();
      }
      const observationId = crypto.randomUUID();
      return request(
        trackerMutations.observe(id, {
          evidenceRef: manualEvidence(label, observationId),
          observationId,
          price,
        })
      );
    },
    values: model.action,
  });

const ItemControls = (
  h: H,
  item: TrackerItem,
  model: Model,
  canWrite: boolean
) => {
  const {
    details: { kind },
    id,
    refundConfirmation,
  } = item;
  return h.div.class("personal-desk").children(
    kind === "price_watch"
      ? ObservationForm(h, id, model, canWrite)
      : RecordForm(h, {
          busy: !canWrite,
          fields: dateFields(kind),
          label: "Save dates",
          onEdit: editAction,
          onSubmit: () =>
            request(trackerMutations.dates(id, datePatch(kind, model.action))),
          values: model.action,
        }),
    kind === "price_watch"
      ? null
      : h.p
          .class("personal-meta")
          .children("Blank date fields leave existing dates unchanged."),
    kind !== "refund" || refundConfirmation !== undefined
      ? null
      : RecordForm(h, {
          busy: !canWrite,
          fields: [evidenceField],
          label: "Confirm refund",
          onEdit: editAction,
          onSubmit: () => {
            const label = field(model.action, "evidence");
            return label
              ? request(
                  trackerMutations.confirmRefund(
                    id,
                    manualEvidence(label, crypto.randomUUID())
                  )
                )
              : Message.Invalid();
          },
          values: model.action,
        }),
    RecordForm(h, {
      busy: !canWrite,
      fields: [
        ["until", "Snooze until (ISO timestamp, e.g. 2027-02-01T09:00:00Z)"],
      ],
      label: "Snooze item",
      onEdit: editAction,
      onSubmit: () => {
        const until = field(model.action, "until");
        return until
          ? request(trackerMutations.snooze(id, until))
          : Message.Invalid();
      },
      values: model.action,
    }),
    h.div.class("personal-actions").children(
      Button(h, {
        disabled: !canWrite,
        label: model.confirmingClose ? "Cancel" : "Close item",
        onClick: Message.CloseToggled(),
      }),
      model.confirmingClose
        ? Button(h, {
            disabled: !canWrite,
            label: "Confirm close",
            onClick: request(trackerMutations.close(id)),
            variant: "danger",
          })
        : null
    )
  );
};

export const ItemDetail = (
  h: H,
  item: TrackerItem,
  model: Model,
  canWrite: boolean
) => {
  const { details, refundConfirmation, snoozedUntil, status } = item;
  const { kind } = details;
  const values = storedDates(details);
  return h.div.class("personal-desk").children(
    h.div
      .class("personal-meta")
      .children(
        h.span.children(kindLabels[kind]),
        StatusBadge(h, "neutral", words(status)),
        h.span.children(`Revision ${item.revision}`)
      ),
    h.div.class("personal-scope").children(
      kind === "price_watch"
        ? null
        : dateFields(kind).map(([key, label]) =>
            h.p
              .key(key)
              .children(
                `${label.replace(" (YYYY-MM-DD)", "")}: ${values[key] || "Not set"}`
              )
          ),
      kind === "price_watch"
        ? h.p.children(`Target: ${moneyLabel(details.targetPrice)}`)
        : null,
      kind === "refund" && details.expectedAmount !== undefined
        ? h.p.children(`Expected: ${moneyLabel(details.expectedAmount)}`)
        : null,
      snoozedUntil === undefined || status !== "snoozed"
        ? null
        : h.p.children(`Snooze set until ${snoozedUntil}`),
      refundConfirmation === undefined
        ? null
        : h.p.children(
            `Refund confirmed: ${refundConfirmation.label} · ${refundConfirmation.recordedAt}`
          ),
      details.evidenceRefs.map((entry) =>
        h.p
          .key(entry.id)
          .children(`Evidence: ${entry.label} · ${entry.recordedAt}`)
      ),
      item.priceObservations.map(({ evidenceRef, observationId, price }) =>
        h.p
          .key(observationId)
          .children(
            `Observed ${moneyLabel(price)} · ${evidenceRef.label} · ${evidenceRef.recordedAt}`
          )
      )
    ),
    status === "closed" ? null : ItemControls(h, item, model, canWrite)
  );
};

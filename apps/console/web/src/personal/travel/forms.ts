import { Button } from "@homelab/design/Button";
import { Checkbox } from "@homelab/design/Checkbox";
import { EmptyState } from "@homelab/design/EmptyState";
import { TextField } from "@homelab/design/TextField";
import { activeCommitment } from "@homelab/domain/travel";
import { preparationDate } from "@homelab/domain/travel-dates";
import type { ChecklistItem } from "@homelab/domain/travel-schema";

import { choice, dateField, draft, edit, run } from "./fields.ts";
import type { TravelModel, View } from "./fields.ts";

const zones = [
  ["", "Choose a time zone"] as const,
  ...["UTC", ...Intl.supportedValuesOf("timeZone")].map(
    (zone) => [zone, zone] as const
  ),
];

export const tripForm = (h: View, model: TravelModel) => {
  const { trip } = model.travel;
  const leg = (name: "departure" | "return", title: string) => {
    const local = draft(model, `${name}.local`, trip?.[name].local);
    const zone = draft(model, `${name}.zone`, trip?.[name].zone);
    return {
      fields: [
        dateField(h, "datetime-local", {
          field: `${name}.local`,
          label: `${title} date and time`,
          value: local,
        }),
        choice(
          h,
          {
            field: `${name}.zone`,
            label: `${title} time zone`,
            value: zone,
          },
          zones
        ),
      ],
      value: { local, zone },
    };
  };
  const departure = leg("departure", "Departure");
  const back = leg("return", "Return");
  return h.section.attr("aria-label", "Trip dates").children(
    h.h2.children("Trip dates"),
    h.form
      .class("travel-form")
      .on(
        "submit",
        () =>
          run(model, {
            departure: departure.value,
            return: back.value,
            type: "SetTrip",
          }),
        { preventDefault: true }
      )
      .children(
        departure.fields,
        back.fields,
        Button(h, {
          label: trip === null ? "Save trip" : "Reschedule trip",
          type: "submit",
          variant: "primary",
        })
      )
  );
};

const suggestion = (h: View, model: TravelModel, item: ChecklistItem) => {
  const { trip } = model.travel;
  const current = activeCommitment(model.travel, item.id);
  const field = `evidence.${item.id}`;
  const usable = model.travel.references.filter(
    (reference) => !reference.revoked
  );
  // A revoked pick has left the list, so it must not be submitted either.
  const picked =
    usable.find((reference) => reference.id === draft(model, field))?.id ?? "";
  const when =
    trip === null
      ? `${item.leadDays} days before departure`
      : `Suggested: ${preparationDate(trip, item.leadDays)} (${item.leadDays} days before departure)`;
  return h.li.key(item.id).children(
    Checkbox(h, {
      onToggle: ({ checked }) =>
        run(model, { done: checked, itemId: item.id, type: "MarkItem" }),
      props: { checked: item.done, label: item.title },
    }),
    h.span.class("travel-muted").children(when),
    current === undefined
      ? [
          choice(
            h,
            { field, label: `Evidence for ${item.title}`, value: picked },
            [
              ["", "No evidence"],
              ...usable.map(
                (reference) =>
                  [
                    reference.id,
                    `${reference.group}: ${reference.ref}`,
                  ] as const
              ),
            ]
          ),
          Button(h, {
            label: `Propose commitment: ${item.title}`,
            onClick: run(model, {
              itemId: item.id,
              referenceId: picked || null,
              type: "Propose",
            }),
          }),
        ]
      : h.span.children(
          current.status === "accepted"
            ? "Confirmed below"
            : "Awaiting your review below"
        )
  );
};

export const checklist = (h: View, model: TravelModel) => {
  const title = draft(model, "item.title");
  const lead = draft(model, "item.lead");
  return h.section.attr("aria-label", "Preparation checklist").children(
    h.h2.children("Preparation checklist"),
    model.travel.items.length === 0
      ? EmptyState(h, {
          icon: "inbox",
          reason: "No preparation items. Add one by hand below.",
        })
      : h.ul
          .class("travel-list")
          .children(
            model.travel.items.map((item) => suggestion(h, model, item))
          ),
    h.form
      .class("travel-form")
      .on(
        "submit",
        () =>
          run(model, {
            leadDays: lead.trim() === "" ? null : Number(lead),
            title,
            type: "AddItem",
          }),
        { preventDefault: true }
      )
      .children(
        TextField(h, {
          id: "item.title",
          label: "Preparation item",
          onUpdate: edit("item.title"),
          value: title,
        }),
        TextField(h, {
          id: "item.lead",
          label: "Days before departure",
          onUpdate: edit("item.lead"),
          value: lead,
        }),
        Button(h, { label: "Add item", type: "submit" })
      )
  );
};

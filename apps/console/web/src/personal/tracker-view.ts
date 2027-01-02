import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { Inspector, PageLayout } from "@homelab/design/PageLayout";
import { Panel } from "@homelab/design/Panel";
import { Select } from "@homelab/design/Select";
import { StatusBadge } from "@homelab/design/Status";
import type { TrackerItem } from "@homelab/personal-tracker/types";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import { PersonalSections } from "./personal-sections.ts";
import {
  RecordForm,
  RecordNotice,
  RecordProgress,
  words,
} from "./records-view.ts";
import { DecisionsView } from "./tracker-decisions-view.ts";
import { createFields, kindLabels } from "./tracker-forms.ts";
import { ItemDetail } from "./tracker-item-view.ts";
import { Message, trackerKinds } from "./tracker-model.ts";
import type { Model } from "./tracker-model.ts";

type H = Html.H<Message>;
const trigger = (h: H, id: string) => h.id(`tracker-${id}`);
const editDraft = (key: string, value: string) =>
  Message.DraftEdited({ field: key, value });
const Kind = Schema.Literals(trackerKinds);
const selectKinds = trackerKinds.map((value) => ({
  label: kindLabels[value],
  value,
}));

const ItemList = (h: H, items: readonly TrackerItem[], busy: boolean) =>
  items.length === 0
    ? EmptyState(h, { icon: "layoutDashboard", reason: "No tracker items yet" })
    : Panel(h, {
        children: h.ul.class("personal-items").children(
          items.map(({ details, id, status }) =>
            h.li
              .key(id)
              .class("personal-item")
              .children(
                h.div.class("personal-actions").children(
                  Button(h, {
                    disabled: busy,
                    label: details.title,
                    onClick: Message.Inspected({ id }),
                    size: "sm",
                  }).attr("id", trigger(h, id)),
                  h.span
                    .class("personal-meta")
                    .children(kindLabels[details.kind]),
                  StatusBadge(
                    h,
                    status === "snoozed" ? "info" : "neutral",
                    words(status)
                  )
                )
              )
          )
        ),
        title: `All items (${items.length})`,
      });

export const TrackerView = (h: H, model: Model, canWrite: boolean) => {
  const { busy, data, draft, kind, problem, selected } = model;
  const item = data?.items.find(({ id }) => id === selected);
  return PageLayout(h, {
    actions: Button(h, {
      disabled: busy,
      label: "Refresh tracker",
      onClick: Message.Refreshed(),
    }),
    body: h.div.class("personal-desk").children(
      h.p
        .class("personal-meta")
        .children("Manual tracker · decision dates evaluated in UTC"),
      data === null ? null : DecisionsView(h, data),
      data === null ? null : ItemList(h, data.items, busy),
      data === null
        ? null
        : Panel(h, {
            children: RecordForm(h, {
              busy: !canWrite,
              choices: Select(h, {
                key: "tracker-kind",
                onEmit: {
                  Picked: ({ value }) =>
                    Schema.is(Kind)(value)
                      ? Message.KindPicked({ kind: value })
                      : undefined,
                },
                props: {
                  defaultValue: kind,
                  disabled: !canWrite,
                  items: selectKinds,
                  label: "Kind",
                },
              }),
              fields: createFields(kind),
              label: "Add tracker item",
              onEdit: editDraft,
              onSubmit: () => Message.Created(),
              values: draft,
            }),
            title: "New tracker item",
          })
    ),
    layout: "inspector",
    notice: h.div.children(
      RecordNotice(h, problem),
      busy ? RecordProgress(h, "Updating tracker…") : null
    ),
    supporting:
      item === undefined
        ? null
        : Inspector(h, {
            body: ItemDetail(h, item, model, canWrite),
            onClose: () => Message.Closed(),
            returnTo: trigger(h, item.id),
            title: item.details.title,
          }),
    title: "Personal tracker",
    toolbar: PersonalSections(h, "PersonalTracker"),
  });
};

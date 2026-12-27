import { PersonalItemKind, PersonalItemStatus } from "@homelab/api/personal";
import type { PersonalItem } from "@homelab/api/personal";
import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { Panel } from "@homelab/design/Panel";
import { Select } from "@homelab/design/Select";
import { StatusBadge } from "@homelab/design/Status";
import { TextField } from "@homelab/design/TextField";
import { DateTime, Option, Schema } from "effect";
import type { Html } from "effect/ui/html";

import { KindFilter, Message, StatusFilter } from "./personal-model.ts";
import type { DeskReading, Model } from "./personal-model.ts";

type Msg = typeof Message.Type;

const statusTone = { done: "ok", open: "neutral", waiting: "warn" } as const;
const label = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1);
const options = (values: readonly string[]) =>
  values.map((value) => ({ label: label(value), value }));
const kindOptions = options(PersonalItemKind.literals);
const statusOptions = options(PersonalItemStatus.literals);
const kindFilters = options(["all", ...PersonalItemKind.literals]);
const statusFilters = options(["all", ...PersonalItemStatus.literals]);
const dateLabel = (iso: string) =>
  Option.match(DateTime.make(iso), {
    onNone: () => "Unknown",
    onSome: (at) =>
      DateTime.format(at, { dateStyle: "medium", timeStyle: "short" }),
  });

const onChoice =
  <A, M>(
    decode: (value: string) => Option.Option<A>,
    message: (value: A) => M
  ) =>
  ({ value }: { readonly value: string }): M | undefined =>
    Option.getOrUndefined(Option.map(decode(value), message));

const textFields = [
  { field: "title", label: "Title" },
  {
    field: "dueDate",
    label: "Due date (YYYY-MM-DD)",
    placeholder: "YYYY-MM-DD",
  },
  { field: "counterparty", label: "Counterparty (optional)" },
  { field: "note", label: "Note (optional)" },
] as const;

export const AddForm = (h: Html.H<Msg>, { draft, busy }: Model) =>
  Panel(h, {
    children: h.form
      .class("personal-form")
      .attrs({ "aria-label": "Add personal item", autocomplete: "off" })
      .on("submit", () => Message.Submitted(), { preventDefault: true })
      .children(
        h.div.class("personal-fields").children(
          Select(h, {
            key: "add-kind",
            onEmit: {
              Picked: onChoice(
                Schema.decodeUnknownOption(PersonalItemKind),
                (kind) => Message.DraftKindChanged({ kind })
              ),
            },
            props: {
              defaultValue: draft.kind,
              disabled: busy,
              items: kindOptions,
              label: "Kind",
            },
          }),
          Select(h, {
            key: "add-status",
            onEmit: {
              Picked: onChoice(
                Schema.decodeUnknownOption(PersonalItemStatus),
                (status) => Message.DraftStatusChanged({ status })
              ),
            },
            props: {
              defaultValue: draft.status,
              disabled: busy,
              items: statusOptions,
              label: "Status",
            },
          }),
          textFields.map((field) =>
            TextField(h, {
              disabled: busy,
              id: h.id(field.field),
              label: field.label,
              onUpdate: (value) =>
                Message.DraftTextChanged({ field: field.field, value }),
              placeholder:
                "placeholder" in field ? field.placeholder : undefined,
              value: draft[field.field],
            })
          )
        ),
        h.div.children(
          Button(h, { disabled: busy, label: "Add item", type: "submit" })
        )
      ),
    title: "Add a personal item",
  });

const ItemRow = (h: Html.H<Msg>, item: PersonalItem, busy: boolean) =>
  h.li
    .key(item.id)
    .class("personal-item")
    .children(
      h.h3.children(item.title),
      h.div
        .class("personal-meta")
        .children(
          h.span.children(label(item.kind)),
          StatusBadge(h, statusTone[item.status], label(item.status)),
          h.span.children(
            item.dueDate === null
              ? "No due date"
              : h.time
                  .attr("datetime", item.dueDate)
                  .children(`Due ${item.dueDate}`)
          ),
          item.reviewedAt === null
            ? null
            : h.time
                .attr("datetime", item.reviewedAt)
                .children(`Reviewed ${dateLabel(item.reviewedAt)}`)
        ),
      item.counterparty === null
        ? null
        : h.p.children("Counterparty: ", item.counterparty),
      item.note === null ? null : h.p.children(item.note),
      h.div.class("personal-actions").children(
        ...PersonalItemStatus.literals
          .filter((status) => status !== item.status)
          .map((status) =>
            Button(h, {
              disabled: busy,
              label: `Set ${status}`,
              onClick: Message.ItemStatusChanged({ id: item.id, status }),
              size: "sm",
              variant: "secondary",
            })
          ),
        Button(h, {
          disabled: busy,
          label: "Mark reviewed",
          onClick: Message.ItemReviewed({ id: item.id }),
          size: "sm",
          variant: "secondary",
        })
      )
    );

export const Items = (
  h: Html.H<Msg>,
  { busy, filterRevision, kind, status }: Model,
  items: readonly PersonalItem[]
) => {
  const filtered = items.filter(
    (item) =>
      (kind === "all" || item.kind === kind) &&
      (status === "all" || item.status === status)
  );
  return Panel(h, {
    children: h.div.class("personal-list").children(
      h.div.class("personal-filters").children(
        Select(h, {
          key: `filter-kind-${filterRevision}`,
          onEmit: {
            Picked: onChoice(Schema.decodeUnknownOption(KindFilter), (value) =>
              Message.KindFiltered({ kind: value })
            ),
          },
          props: {
            defaultValue: kind,
            items: kindFilters,
            label: "Filter by kind",
          },
        }),
        Select(h, {
          key: `filter-status-${filterRevision}`,
          onEmit: {
            Picked: onChoice(
              Schema.decodeUnknownOption(StatusFilter),
              (value) => Message.StatusFiltered({ status: value })
            ),
          },
          props: {
            defaultValue: status,
            items: statusFilters,
            label: "Filter by status",
          },
        })
      ),
      filtered.length === 0
        ? EmptyState(h, {
            action: {
              label: "Clear filters",
              onClick: Message.ClearedFilters(),
            },
            icon: "search",
            reason: "No personal items match these filters",
          })
        : h.ul
            .class("personal-items")
            .children(filtered.map((item) => ItemRow(h, item, busy)))
    ),
    title: "Personal items",
  });
};

export const DeskNotice = (
  h: Html.H<Msg>,
  { desk, reason, state }: DeskReading
) => {
  switch (state) {
    case "loading": {
      return h.p.attr("role", "status").children("Loading personal desk…");
    }
    case "invalid": {
      return InlineAlert(h, {
        kind: "danger",
        reason: reason ?? "The personal desk store is invalid.",
        role: "alert",
      });
    }
    case "unavailable": {
      return InlineAlert(h, {
        kind: "neutral",
        reason: reason ?? "The personal desk is unavailable.",
        role: "alert",
      });
    }
    case "stale": {
      const when = desk?.lastUpdatedAt
        ? dateLabel(desk.lastUpdatedAt)
        : "Unknown";
      return InlineAlert(h, {
        kind: "warn",
        reason: `Personal items are stale. Last updated: ${when}.`,
      });
    }
    default: {
      return null;
    }
  }
};

import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import type { Html } from "effect/ui/html";

import type { AppRoute } from "../registry/routes.ts";
import { currentStatuses, statuses } from "./service-history.ts";
import { Message } from "./uptime-message.ts";

export const UptimeFilters = (
  h: Html.H<typeof Message.Type>,
  {
    history,
    infra,
    q = "",
    sort,
    status = "",
  }: Extract<AppRoute, { _tag: "Uptime" }>["search"]
) => {
  const current = currentStatuses.find((value) => value === status);
  return CollectionToolbar<typeof Message.Type>(h, {
    active: [
      ...(q ? [{ id: "search", label: "Search", value: q }] : []),
      ...(current
        ? [{ id: "status", label: "Status", value: statuses[current].label }]
        : []),
      ...(infra === "all"
        ? [{ id: "infra", label: "Infrastructure", value: "Shown" }]
        : []),
      ...(history === "shown"
        ? [{ id: "history", label: "History", value: "Shown" }]
        : []),
    ],
    display: h.select
      .class("uptime-sort")
      .attrs({ "aria-label": "Sort services" })
      .value(sort ?? "")
      .on("change", ({ value }) =>
        value === "name" || value === "uptime"
          ? Message.SelectedSort({ sort: value })
          : Message.SelectedSort({})
      )
      .children(
        h.option.attrs({ value: "" }).children("Sort: Needs attention"),
        h.option.attrs({ value: "name" }).children("Service name"),
        h.option.attrs({ value: "uptime" }).children("Lowest uptime")
      ),
    filters: h.div.class("uptime-filter").children(
      h.label.class("uptime-filter").children(
        h.span.children("Current status"),
        h.select
          .attrs({ "aria-label": "Current status", "data-filter": "status" })
          .value(current ?? "")
          .on("change", ({ value }) =>
            Message.SelectedStatus({ status: value })
          )
          .children(
            h.option.attrs({ value: "" }).children("All statuses"),
            currentStatuses.map((value) =>
              h.option
                .key(value)
                .attrs({ value })
                .children(statuses[value].label)
            )
          )
      ),
      h.label.class("uptime-infra-toggle").children(
        // ui-field: Filter chips target the native input by data-filter; checked binds its live state.
        h.input
          .attrs({
            "aria-label": "Show infrastructure",
            "data-filter": "infra",
            type: "checkbox",
          })
          .checked(infra === "all")
          .on("change", ({ checked }) =>
            Message.ToggledInfrastructure({ checked })
          ),
        "Show infrastructure"
      ),
      h.label.class("uptime-infra-toggle").children(
        // ui-field: Filter chips target the native input by data-filter; checked binds its live state.
        h.input
          .attrs({
            "aria-label": "Show history",
            "data-filter": "history",
            type: "checkbox",
          })
          .checked(history === "shown")
          .on("change", ({ checked }) => Message.ToggledHistory({ checked })),
        "Show history"
      )
    ),
    id: h.id("uptime-search"),
    label: "Search services",
    onClear: () => Message.ClearedFilters(),
    onRemove: (id) => {
      if (id === "infra") {
        return Message.ToggledInfrastructure({ checked: false });
      }
      if (id === "history") {
        return Message.ToggledHistory({ checked: false });
      }
      return id === "search"
        ? Message.UpdatedSearch({ value: "" })
        : Message.SelectedStatus({ status: "" });
    },
    onSearch: (value) => Message.UpdatedSearch({ value }),
    placeholder: "Search services…",
    search: q,
  });
};

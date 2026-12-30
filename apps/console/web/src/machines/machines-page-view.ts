import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
// The Machines page's view and list-control fragments.
import { SavedFilters } from "@homelab/design/DataTable/SavedFilters";
import { PageLayout } from "@homelab/design/PageLayout";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { ConnectionFailure } from "./connection-failure.ts";
import { FleetNotice, fleetEvidenceOf } from "./fleet-evidence.ts";
import { listBodyFragment } from "./machines-list.ts";
import { MachinesMessage, MachinesPageDef } from "./machines-page-def.ts";
import type { SortColumn } from "./machines-page-def.ts";
import type { MachineSavedFilter } from "./saved-filter-decode.ts";

const sortOptions = [
  ["name", "Machine"],
  ["status", "Status"],
  ["cpu", "CPU"],
  ["memory", "Memory"],
  ["disk", "Fullest volume"],
  ["roles", "Role"],
  ["ip", "Address"],
  ["age", "Age"],
  ["change", "Last change"],
] as const;

const MachineSort = MachinesPageDef.fragment(
  (h, sort: SortColumn, dir: "asc" | "desc") =>
    h.div.class("machine-sort").children(
      h.select
        .attrs({ "aria-label": "Sort machines" })
        .value(sort)
        .on("change", ({ value }) => {
          const selected = sortOptions.find(([key]) => key === value);
          return selected
            ? MachinesMessage.PressedSort({ column: selected[0] })
            : undefined;
        })
        .children(
          ...sortOptions.map(([key, label]) =>
            h.option.attrs({ value: key }).children(`Sort by ${label}`)
          )
        ),
      h.button
        .class("button", "button-secondary", "button-sm")
        .attrs({
          "aria-label": dir === "asc" ? "Sort descending" : "Sort ascending",
          type: "button",
        })
        .on("click", MachinesMessage.PressedSort({ column: sort }))
        .children(dir === "asc" ? "↑" : "↓")
    )
);

const MachineFilterBar = MachinesPageDef.fragment(
  (
    h,
    props: {
      readonly readiness: "" | "ready" | "not-ready";
      readonly role: string | undefined;
      readonly roles: readonly string[];
      readonly unhealthy: boolean;
    }
  ) =>
    h.div
      .attrs({ "aria-label": "Machine filters", role: "group" })
      .class("machine-filters")
      .children(
        ...(
          [
            ["", "All readiness"],
            ["ready", "Ready"],
            ["not-ready", "Not ready or unknown"],
          ] as const
        ).map(([value, label]) =>
          h.button
            .attrs({
              "aria-pressed": props.readiness === value ? "true" : "false",
              "data-filter": "readiness",
              type: "button",
            })
            .on("click", MachinesMessage.UpdatedReadiness({ value }))
            .children(label)
        ),
        ...props.roles.map((role) =>
          h.button
            .attrs({
              "aria-pressed": props.role === role ? "true" : "false",
              "data-filter": "role",
              type: "button",
            })
            .on(
              "click",
              MachinesMessage.UpdatedRole({
                value: props.role === role ? "" : role,
              })
            )
            .children(role)
        ),
        h.button
          .attrs({
            "aria-pressed": props.unhealthy ? "true" : "false",
            "data-filter": "unhealthy",
            type: "button",
          })
          .on(
            "click",
            MachinesMessage.UpdatedUnhealthy({ value: !props.unhealthy })
          )
          .children("Unhealthy only")
      )
);

const SavedFilterBar = MachinesPageDef.fragment(
  (
    h,
    model: {
      readonly feedback: string;
      readonly nameDraft: string;
      readonly savedFilters: readonly MachineSavedFilter[];
      readonly selectedFilter: string;
    }
  ) =>
    h.details
      .attrs({ name: "collection-tools" })
      .class("machine-saved-views", "collection-toolbar-disclosure")
      .children(
        h.summary.children("Saved views"),
        h.div.class("collection-toolbar-panel").children(
          SavedFilters(h, {
            feedback: model.feedback,
            name: model.nameDraft,
            onName: (value) =>
              MachinesMessage.UpdatedSavedFilterName({ value }),
            onOpen: MachinesMessage.OpenSavedFilter(),
            onRemove: MachinesMessage.RemoveSavedFilter(),
            onRename: MachinesMessage.RenameSavedFilter(),
            onSave: MachinesMessage.SaveCurrentFilter(),
            onSelected: (value) => MachinesMessage.PickedSavedFilter({ value }),
            options: model.savedFilters.map((saved) => ({
              name: saved.name,
              value: saved.name,
            })),
            selected: model.selectedFilter,
          })
        )
      )
);

export const MachinesPageView = MachinesPageDef.fragment(
  (
    h,
    model: {
      readonly feedback: string;
      readonly nameDraft: string;
      readonly savedFilters: readonly MachineSavedFilter[];
      readonly selectedFilter: string;
    }
  ) => {
    const route =
      h.props.route._tag === "Machines"
        ? h.props.route
        : AppRoute.Machines({ params: {}, search: {} });
    const {
      capacity,
      dir: routeDir,
      filter: routeFilter,
      page,
      pageSize,
      readiness,
      role,
      sort: routeSort,
      unhealthy,
    } = route.search;
    const filter = routeFilter ?? "";
    const sort: SortColumn = routeSort ?? "name";
    const dir = routeDir ?? "asc";
    const reading = readStream(h.queries.machines);
    const fleet = fleetEvidenceOf(h.queries.fleet);
    const roles = [
      ...new Set(
        (reading.data?.machines ?? []).flatMap((machine) => machine.roles)
      ),
    ].toSorted();
    const retryHref = AppRoute.print(route);
    const title =
      capacity === undefined
        ? "Machines"
        : `Machines · ${capacity.toUpperCase()} readings`;
    if (reading.data === null) {
      return PageLayout(h, {
        body: h.div.children(
          FleetNotice(h, fleet.notice, retryHref),
          reading.state === "down"
            ? ConnectionFailure(h, "The cluster is unreachable.", retryHref)
            : h.p.attr("role", "status").children("Connecting to the cluster…")
        ),
        layout: "collection",
        title,
      });
    }
    return PageLayout(h, {
      body: h.div.class("machines-page").children(
        // The stream ended for good, so only a reload brings it back.
        reading.state === "down"
          ? ConnectionFailure(h, "The cluster is unreachable.", retryHref)
          : null,
        listBodyFragment(h, reading.data, reading, fleet, {
          capacity,
          dir,
          filter,
          page,
          pageSize,
          readiness,
          retryHref,
          role,
          sort,
          unhealthy: unhealthy === "true",
        })
      ),
      layout: "collection",
      title,
      toolbar: CollectionToolbar(h, {
        active: [
          ...(filter === ""
            ? []
            : [{ id: "search", label: "Search", value: filter }]),
          ...(readiness === undefined
            ? []
            : [
                {
                  id: "readiness",
                  label: "Readiness",
                  value:
                    readiness === "not-ready"
                      ? "Not ready or unknown"
                      : "Ready",
                },
              ]),
          ...(role === undefined
            ? []
            : [{ id: "role", label: "Role", value: role }]),
          ...(unhealthy === "true"
            ? [
                {
                  id: "unhealthy",
                  label: "Health",
                  value: "Unhealthy",
                },
              ]
            : []),
        ],
        display: MachineSort(h, sort, dir),
        filters: MachineFilterBar(h, {
          readiness: readiness ?? "",
          role,
          roles,
          unhealthy: unhealthy === "true",
        }),
        id: "machines-filter",
        label: "Filter machines",
        onClear: () => MachinesMessage.ResetFilters(),
        onRemove: (id) => {
          if (id === "search") {
            return MachinesMessage.UpdatedFilter({ value: "" });
          }
          if (id === "readiness") {
            return MachinesMessage.UpdatedReadiness({ value: "" });
          }
          if (id === "role") {
            return MachinesMessage.UpdatedRole({ value: "" });
          }
          return MachinesMessage.UpdatedUnhealthy({ value: false });
        },
        onSearch: (value) => MachinesMessage.UpdatedFilter({ value }),
        placeholder: "Search machines",
        savedViews: SavedFilterBar(h, model),
        search: filter,
      }),
    });
  }
);

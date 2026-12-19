import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
// The Machines page's view and list-control fragments.
import { SavedFilters } from "@homelab/design/DataTable/SavedFilters";
import { PageHeader } from "@homelab/design/PageHeader";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { listBodyFragment } from "./machines-list.ts";
import { MachinesMessage, MachinesPageDef } from "./machines-page-def.ts";
import type { SortColumn } from "./machines-page-def.ts";
import type { MachineSavedFilter } from "./saved-filter-decode.ts";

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
            ["not-ready", "Not ready"],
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
    const roles = [
      ...new Set(
        (reading.data?.machines ?? []).flatMap((machine) => machine.roles)
      ),
    ].toSorted();
    return h.section
      .attrs({ "aria-label": "Machines" })
      .class("page", "machines-page")
      .children(
        PageHeader(h, {
          title:
            capacity === undefined
              ? "Machines"
              : `Machines · ${capacity.toUpperCase()} readings`,
        }),
        reading.data === null
          ? h.p.attr("role", "status").children("Connecting to the cluster…")
          : [
              CollectionToolbar(h, {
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
                          value: readiness,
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
                placeholder: "Filter machines…",
                savedViews: SavedFilterBar(h, model),
                search: filter,
              }),
              listBodyFragment(h, reading.data, reading, {
                capacity,
                dir,
                filter,
                page,
                pageSize,
                readiness,
                role,
                sort,
                unhealthy: unhealthy === "true",
              }),
            ]
      );
  }
);

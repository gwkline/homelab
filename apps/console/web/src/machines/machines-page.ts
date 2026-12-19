// The list keeps its sort and filter in the route and reads freshness from the shared shell.

import { Command, Component, Router } from "effect/ui";

import { AppRoute } from "../registry/routes.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  pageUrlValue,
} from "./machines-page-def.ts";
import { MachinesPageView } from "./machines-page-view.ts";
import { MachineQueries } from "./queries.ts";
import type { MachineSavedFilter } from "./saved-filter-decode.ts";
import {
  SavedFilterLayers,
  WriteMachineSavedFiltersCommand,
} from "./saved-filters-write.ts";

import "./machines-list.css";

const MachinesPage = MachinesPageDef.make({
  init: ($) => ({
    feedback: "",
    nameDraft: "",
    savedFilters: $.props.savedFilters,
    selectedFilter: "",
  }),
  update: {
    ChangePage: ($, { page }) => {
      const { route } = $.props;
      if (route._tag === "Machines") {
        return $.run(
          Router.patchSearch(
            AppRoute,
            route,
            {
              page: pageUrlValue(page),
            },
            { history: "push" }
          ).pipe(Command.asNoop)
        );
      }
      return $.model;
    },
    ChangePageSize: ($, { value }) => {
      const { route } = $.props;
      if (route._tag === "Machines") {
        return $.run(
          Router.patchSearch(
            AppRoute,
            route,
            {
              page: undefined,
              pageSize: value,
            },
            { history: "push" }
          ).pipe(Command.asNoop)
        );
      }
      return $.model;
    },
    NormalizePage: ($, { page }) => {
      const { route } = $.props;
      if (route._tag === "Machines") {
        return $.run(
          Router.patchSearch(AppRoute, route, {
            page: pageUrlValue(page),
          }).pipe(Command.asNoop)
        );
      }
      return $.model;
    },
    OpenSavedFilter: ($) => {
      const { route } = $.props;
      const { savedFilters, selectedFilter } = $.model;
      const saved = savedFilters.find((entry) => entry.name === selectedFilter);
      if (route._tag === "Machines" && saved !== undefined) {
        return $.run(
          Router.patchSearch(AppRoute, route, {
            capacity: saved.query.capacity,
            filter: saved.query.filter,
            page: undefined,
            readiness: saved.query.readiness,
            role: saved.query.role,
            unhealthy: saved.query.unhealthy,
          }).pipe(Command.asNoop)
        );
      }
      return $.evolve({ feedback: "Choose a saved filter to open." });
    },
    PickedSavedFilter: ($, { value }) =>
      $.evolve({
        feedback: "",
        nameDraft:
          $.model.savedFilters.find((entry) => entry.name === value)?.name ??
          "",
        selectedFilter: value,
      }),
    PressedRow: ($, { name }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Machine({ params: { name } })).pipe(
          Command.asNoop
        )
      ),
    PressedSort: ($, { column }) => {
      const { route } = $.props;
      if (route._tag === "Machines") {
        const dir =
          (route.search.sort ?? "name") === column &&
          route.search.dir !== "desc"
            ? "desc"
            : "asc";
        return $.run(
          Router.patchSearch(AppRoute, route, { dir, sort: column }).pipe(
            Command.asNoop
          )
        );
      }
      return $.model;
    },
    RemoveSavedFilter: ($) => {
      const { savedFilters, selectedFilter } = $.model;
      if (selectedFilter === "") {
        return $.evolve({ feedback: "Choose a saved filter to remove." });
      }
      const filters = savedFilters.filter(
        (entry) => entry.name !== selectedFilter
      );
      return $.run(writeSavedFilters(filters, "", "Saved filter removed."));
    },
    RenameSavedFilter: ($) => {
      const { nameDraft, savedFilters, selectedFilter } = $.model;
      const current = savedFilters.find(
        (entry) => entry.name === selectedFilter
      );
      const name = nameDraft.trim();
      if (current === undefined) {
        return $.evolve({ feedback: "Choose a saved filter to rename." });
      }
      if (name === "") {
        return $.evolve({ feedback: "Enter a name for this saved filter." });
      }
      if (
        savedFilters.some(
          (entry) =>
            entry.name !== current.name &&
            entry.name.toLowerCase() === name.toLowerCase()
        )
      ) {
        return $.evolve({
          feedback: "A saved filter with that name already exists.",
        });
      }
      const filters = savedFilters.map((entry) =>
        entry.name === current.name ? { ...entry, name } : entry
      );
      return $.run(writeSavedFilters(filters, name, "Saved filter renamed."));
    },
    ResetFilters: ($) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          filter: undefined,
          page: undefined,
          readiness: undefined,
          role: undefined,
          unhealthy: undefined,
        }).pipe(Command.asNoop)
      ),
    SaveCurrentFilter: ($) => {
      const { route } = $.props;
      const { nameDraft, savedFilters } = $.model;
      const name = nameDraft.trim();
      if (name === "") {
        return $.evolve({ feedback: "Enter a name for this saved filter." });
      }
      if (
        savedFilters.some(
          (entry) => entry.name.toLowerCase() === name.toLowerCase()
        )
      ) {
        return $.evolve({
          feedback: "A saved filter with that name already exists.",
        });
      }
      const filters = [
        ...savedFilters,
        {
          name,
          query:
            route._tag === "Machines"
              ? {
                  capacity: route.search.capacity,
                  filter: route.search.filter,
                  readiness: route.search.readiness,
                  role: route.search.role,
                  unhealthy: route.search.unhealthy,
                }
              : {},
          scope: "machines" as const,
        },
      ];
      return $.run(
        writeSavedFilters(filters, name, "Filter saved on this device.")
      );
    },
    SavedFiltersStoreFailed: ($) =>
      $.evolve({
        feedback: "Saved filters could not be written to browser storage.",
      }),
    SavedFiltersStored: ($, { feedback, filters, selectedFilter }) =>
      $.evolve({ feedback, savedFilters: filters, selectedFilter }),
    UpdatedFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          filter: value === "" ? undefined : value,
          page: undefined,
        }).pipe(Command.asNoop)
      ),
    UpdatedReadiness: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          page: undefined,
          readiness: value === "" ? undefined : value,
        }).pipe(Command.asNoop)
      ),
    UpdatedRole: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          page: undefined,
          role: value === "" ? undefined : value,
        }).pipe(Command.asNoop)
      ),
    UpdatedSavedFilterName: ($, { value }) =>
      $.evolve({ feedback: "", nameDraft: value }),
    UpdatedUnhealthy: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          page: undefined,
          unhealthy: value ? "true" : undefined,
        }).pipe(Command.asNoop)
      ),
  },
  view: (h, model) => MachinesPageView(h, model),
});

const writeSavedFilters = (
  filters: readonly MachineSavedFilter[],
  selectedFilter: string,
  feedback: string
) =>
  WriteMachineSavedFiltersCommand.make({ filters }).pipe(
    Command.map((written) =>
      written
        ? MachinesMessage.SavedFiltersStored({
            feedback,
            filters,
            selectedFilter,
          })
        : MachinesMessage.SavedFiltersStoreFailed()
    )
  );

// The page owns its query layers; the entry owns only the transport.
export const MachinesPageLive = MachinesPage.pipe(
  Component.provide([MachineQueries, SavedFilterLayers])
);

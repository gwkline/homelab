import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import type { ActiveCollectionFilter } from "@homelab/design/CollectionToolbar";

import type { AppRoute } from "../registry/routes.ts";
import { activityScope, subjectLabel } from "./activity-scope.ts";
import { EventsPageDef } from "./events-page-def.ts";

type EventsSearch = Extract<AppRoute, { _tag: "Events" }>["search"];

interface EventsFiltersProps {
  readonly kinds: readonly string[];
  readonly namespaces: readonly string[];
  readonly search: EventsSearch;
}

const activeFiltersOf = (
  search: EventsSearch,
  scope: readonly ActiveCollectionFilter[]
): readonly ActiveCollectionFilter[] => [
  ...(search.filter
    ? [{ id: "filter", label: "Search", value: search.filter }]
    : []),
  ...(search.namespace
    ? [{ id: "namespace", label: "Namespace", value: search.namespace }]
    : []),
  ...(search.type ? [{ id: "type", label: "Type", value: search.type }] : []),
  ...(search.kind
    ? [
        {
          id: "kind",
          label: "Resource",
          value: subjectLabel(search.kind) ?? search.kind,
        },
      ]
    : []),
  ...scope,
];

const removeFilterPatch = (
  id: string,
  scope: readonly ActiveCollectionFilter[]
) => {
  if (id === "involved" && scope.length === 1) {
    return {
      _tag: "SearchChanged" as const,
      involved: undefined,
      objectNamespace: undefined,
      objectUid: undefined,
    };
  }
  const patches: Readonly<Record<string, Partial<EventsSearch>>> = {
    filter: { filter: undefined },
    involved: { involved: undefined },
    kind: { kind: undefined },
    namespace: { namespace: undefined },
    objectNamespace: { objectNamespace: undefined },
    objectUid: { objectUid: undefined },
    type: { type: undefined },
  };
  return { _tag: "SearchChanged" as const, ...patches[id] };
};

const FilterControls = EventsPageDef.fragment(
  (h, props: EventsFiltersProps) => {
    const { kinds, namespaces, search } = props;
    const nsOptions =
      search.namespace && !namespaces.includes(search.namespace)
        ? [search.namespace, ...namespaces]
        : namespaces;
    const kindOptions =
      search.kind && !kinds.includes(search.kind)
        ? [search.kind, ...kinds]
        : kinds;
    return h.div.class("events-controls").children(
      h.label.children(
        h.span.children("Namespace"),
        h.select
          .attr("data-filter", "namespace")
          .attrs({ "aria-label": "Namespace" })
          .value(search.namespace ?? "")
          .on("change", ({ value }) => ({
            _tag: "SearchChanged" as const,
            namespace: value || undefined,
          }))
          .children(
            h.option.attrs({ value: "" }).children("All namespaces"),
            ...nsOptions.map((ns) => h.option.attrs({ value: ns }).children(ns))
          )
      ),
      h.label.children(
        h.span.children("Type"),
        h.select
          .attr("data-filter", "type")
          .attrs({ "aria-label": "Event type" })
          .value(search.type ?? "")
          .on("change", ({ value }) => ({
            _tag: "SearchChanged" as const,
            type: value === "Warning" || value === "Normal" ? value : undefined,
          }))
          .children(
            h.option.attrs({ value: "" }).children("All types"),
            h.option.attrs({ value: "Warning" }).children("Warnings"),
            h.option.attrs({ value: "Normal" }).children("Normal")
          )
      ),
      h.label.children(
        h.span.children("Resource"),
        h.select
          .attr("data-filter", "kind")
          .attrs({ "aria-label": "Resource kind" })
          .value(search.kind ?? "")
          .on("change", ({ value }) => ({
            _tag: "SearchChanged" as const,
            kind: value || undefined,
          }))
          .children(
            h.option.attrs({ value: "" }).children("All resources"),
            ...kindOptions.map((kind) =>
              h.option
                .attrs({ value: kind })
                .children(subjectLabel(kind) ?? kind)
            )
          )
      ),
      h.label.children(
        h.span.children("Involved object"),
        h.input
          .attrs({
            "data-filter": "involved",
            placeholder: "Kind/name",
            type: "search",
            value: search.involved ?? "",
          })
          .on("input", ({ value }) => ({
            _tag: "SearchChanged" as const,
            involved: value || undefined,
            objectUid: undefined,
          }))
      ),
      ...(["objectNamespace", "objectUid"] as const).map((key) =>
        search[key] === undefined
          ? null
          : h.label.children(
              h.span.children(
                key === "objectUid" ? "Object UID" : "Object namespace"
              ),
              h.input
                .attrs({
                  "data-filter": key,
                  type: "text",
                  value: search[key],
                })
                .on("input", ({ value }) => ({
                  _tag: "SearchChanged" as const,
                  ...(key === "objectNamespace"
                    ? { objectUid: undefined }
                    : {}),
                  [key]: value || undefined,
                }))
            )
      )
    );
  }
);

export const EventsFilters = EventsPageDef.fragment(
  (h, props: EventsFiltersProps) => {
    const { search } = props;
    const scope = activityScope(search);
    return CollectionToolbar(h, {
      active: activeFiltersOf(search, scope),
      filters: FilterControls(h, props),
      id: "events-filter",
      label: "Search Events",
      onClear: () => ({
        _tag: "SearchChanged" as const,
        filter: undefined,
        interval: undefined,
        involved: undefined,
        kind: undefined,
        namespace: undefined,
        objectNamespace: undefined,
        objectUid: undefined,
        type: undefined,
      }),
      onRemove: (id) => removeFilterPatch(id, scope),
      onSearch: (value) => ({
        _tag: "SearchChanged" as const,
        filter: value || undefined,
      }),
      placeholder: "Search activity",
      savedViews: h.children.savedViews(),
      search: search.filter ?? "",
    });
  }
);

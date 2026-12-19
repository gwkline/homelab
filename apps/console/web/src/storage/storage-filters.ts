import type { StorageSnapshot } from "@homelab/api/storage";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";

import type { AppRoute } from "../registry/routes.ts";
import { StorageMessage, StoragePageDef } from "./storage-page-def.ts";

export const StorageFilters = StoragePageDef.fragment(
  (
    h,
    route: Extract<AppRoute, { _tag: "Storage" }>,
    snapshot: StorageSnapshot | null
  ) =>
    CollectionToolbar(h, {
      active: [
        ...(route.search.filter
          ? [{ id: "search", label: "Search", value: route.search.filter }]
          : []),
        ...(route.search.namespace
          ? [
              {
                id: "namespace",
                label: "Namespace",
                value: route.search.namespace,
              },
            ]
          : []),
        ...(route.search.node
          ? [{ id: "node", label: "Node", value: route.search.node }]
          : []),
      ],
      filters: h.div.children(
        h.label.children(
          h.span.children("Namespace scope"),
          h.select
            .attrs({
              "aria-label": "Namespace scope",
              "data-filter": "namespace",
            })
            .value(route.search.namespace ?? "")
            .on("change", ({ value }) =>
              StorageMessage.ChangeNamespace({ value })
            )
            .children(
              h.option.attrs({ value: "" }).children("All namespaces"),
              ...[
                ...new Set(
                  [
                    route.search.namespace ?? "",
                    ...(snapshot?.volumes ?? []).map(
                      (volume) => volume.namespace
                    ),
                  ].filter(Boolean)
                ),
              ]
                .toSorted()
                .map((namespace) =>
                  h.option.attrs({ value: namespace }).children(namespace)
                )
            )
        ),
        h.label.children(
          h.span.children("Node scope"),
          h.select
            .attrs({ "aria-label": "Node scope", "data-filter": "node" })
            .value(route.search.node ?? "")
            .on("change", ({ value }) => StorageMessage.ChangeNode({ value }))
            .children(
              h.option.attrs({ value: "" }).children("All observed nodes"),
              ...[
                ...new Set(
                  [
                    route.search.node ?? "",
                    ...(snapshot?.volumes ?? []).flatMap((volume) =>
                      volume.observations.flatMap((observation) =>
                        observation.node === null ? [] : [observation.node]
                      )
                    ),
                  ].filter(Boolean)
                ),
              ]
                .toSorted()
                .map((node) => h.option.attrs({ value: node }).children(node))
            )
        )
      ),
      id: "storage-filter",
      label: "Filter volumes",
      onClear: () => StorageMessage.ResetFilters(),
      onRemove: (id) => {
        if (id === "namespace") {
          return StorageMessage.ChangeNamespace({ value: "" });
        }
        if (id === "node") {
          return StorageMessage.ChangeNode({ value: "" });
        }
        return StorageMessage.UpdatedFilter({ value: "" });
      },
      onSearch: (value) => StorageMessage.UpdatedFilter({ value }),
      placeholder: "Search namespace or claim…",
      savedViews: h.children.savedViews(),
      search: route.search.filter ?? "",
    })
);

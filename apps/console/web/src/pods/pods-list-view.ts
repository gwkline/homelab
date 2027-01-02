import type { PodsWatch } from "@homelab/api/machines";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageLayout } from "@homelab/design/PageLayout";
import type { PodSummary } from "@homelab/domain/pod";

import type { AppRoute } from "../registry/routes.ts";
import { podState } from "./pod-state.ts";
import { PodsPageDef } from "./pods-page-def.ts";
import { PodsResults } from "./pods-results.ts";

const Page = PodsPageDef;
type PodSort =
  | "name"
  | "namespace"
  | "phase"
  | "readiness"
  | "restarts"
  | "node";

const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b));

const sortValue = (
  column: PodSort,
  pod: PodSummary
): string | number | null => {
  switch (column) {
    case "namespace": {
      return pod.namespace;
    }
    case "phase": {
      return podState(pod);
    }
    case "readiness": {
      return pod.readyContainers === null || pod.totalContainers === 0
        ? -1
        : pod.readyContainers / pod.totalContainers;
    }
    case "restarts": {
      return pod.restarts;
    }
    case "node": {
      return pod.nodeName ?? "";
    }
    default: {
      return pod.name;
    }
  }
};

const matchesPod = (
  pod: PodSummary,
  namespace: string | undefined,
  term: string
) =>
  (namespace === undefined || pod.namespace === namespace) &&
  (term === "" ||
    pod.name.toLocaleLowerCase().includes(term) ||
    pod.phase.toLocaleLowerCase().includes(term) ||
    podState(pod).toLocaleLowerCase().includes(term) ||
    (pod.waitingReason ?? "").toLocaleLowerCase().includes(term) ||
    (pod.nodeName ?? "").toLocaleLowerCase().includes(term));

const freshnessText = (status: PodsWatch["status"]): string => {
  if (status === "live") {
    return "Live";
  }
  if (status === "unconfirmed") {
    return "Not confirmed live · showing the latest pods received";
  }
  if (status === "reconnecting") {
    return "Reconnecting · showing last observed pods";
  }
  return "Access denied · showing last observed pods";
};

const scopeLabel = (scope: string | undefined, count: number, total: number) =>
  `${scope === undefined ? "All observed namespaces" : `Namespace ${scope}`} · ${count} of ${total} pods`;

const comparePodsBySort = (
  sort: PodSort,
  direction: number,
  a: PodSummary,
  b: PodSummary
) => {
  const left = sortValue(sort, a);
  const right = sortValue(sort, b);
  let order = 0;
  if (left === null) {
    order = right === null ? 0 : 1;
  } else if (right === null) {
    order = -1;
  } else {
    order = direction * compare(left, right);
  }
  return (
    order || compare(`${a.namespace}/${a.name}`, `${b.namespace}/${b.name}`)
  );
};

const Pods = Page.fragment((h, watch: PodsWatch, route: AppRoute) => {
  if (route._tag !== "Pods") {
    return h.p.attr("role", "status").children("Opening pod collection…");
  }
  const { search } = route;
  const scope = search.namespace;
  const term = (search.filter ?? "").trim().toLocaleLowerCase();
  const namespaces = [
    ...new Set(watch.pods.map((pod) => pod.namespace)),
  ].toSorted();
  const matching = watch.pods.filter((pod) => matchesPod(pod, scope, term));
  const sort = search.sort ?? "name";
  const dir = search.dir === "desc" ? -1 : 1;
  const sorted = matching.toSorted((a, b) =>
    comparePodsBySort(sort, dir, a, b)
  );
  const pageSize = 25;
  const pageCount = Math.ceil(sorted.length / pageSize);
  const requestedPage = Math.trunc(Number(search.page ?? "1"));
  const page = requestedPage > 0 ? requestedPage : 1;
  const rows = sorted.slice((page - 1) * pageSize, page * pageSize);
  return PageLayout(h, {
    body: h.div.class("pods-page").children(
      h.p
        .class("pods-scope")
        .attrs({ "aria-live": "polite" })
        .children(scopeLabel(scope, matching.length, watch.pods.length)),
      watch.status === "live"
        ? null
        : h.p
            .attrs({ role: "status" })
            .class("pods-freshness")
            .children(freshnessText(watch.status)),
      PodsResults(h, {
        dir: search.dir ?? "asc",
        hasFilter: Boolean(term || scope),
        page,
        pageCount,
        rows,
        sort: search.sort ?? "name",
      })
    ),
    layout: "collection",
    title: "Pods",
    toolbar: CollectionToolbar(h, {
      active: [
        ...(search.filter
          ? [{ id: "search", label: "Search", value: search.filter }]
          : []),
        ...(scope
          ? [{ id: "namespace", label: "Namespace", value: scope }]
          : []),
      ],
      filters: h.div.class("pods-controls").children(
        h.label.children(
          h.span.children("Namespace"),
          h.select
            .attr("data-filter", "namespace")
            .attrs({ "aria-label": "Namespace" })
            .value(scope ?? "")
            .on("change", ({ value }) => ({
              _tag: "SearchChanged" as const,
              namespace: value || undefined,
            }))
            .children(
              h.option.attrs({ value: "" }).children("All observed namespaces"),
              ...(scope !== undefined && !namespaces.includes(scope)
                ? [h.option.attrs({ value: scope }).children(scope)]
                : []),
              ...namespaces.map((namespace) =>
                h.option.attrs({ value: namespace }).children(namespace)
              )
            )
        )
      ),
      id: "pods-filter",
      label: "Search pods",
      onClear: () => ({
        _tag: "SearchChanged" as const,
        filter: undefined,
        namespace: undefined,
      }),
      onRemove: (id) =>
        id === "search"
          ? { _tag: "SearchChanged" as const, filter: undefined }
          : { _tag: "SearchChanged" as const, namespace: undefined },
      onSearch: (value) => ({
        _tag: "SearchChanged" as const,
        filter: value || undefined,
      }),
      placeholder: "Search pods, machines or status",
      savedViews: h.children.savedViews(),
      search: search.filter ?? "",
    }),
  });
});

export const PodsListView = Pods;

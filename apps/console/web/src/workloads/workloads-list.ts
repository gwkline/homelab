import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import { readinessOf } from "./readiness.ts";
import type { Group } from "./workloads-model.ts";
import { identity, linkTo, workloadService } from "./workloads-model.ts";
import type { WorkloadsSearch } from "./workloads-search.ts";

export const ReadinessLine = <M>(h: Html.H<M>, group: Group) => {
  const { label, note, ready, target, attention } = readinessOf(group);
  return h.div
    .class("app-readiness")
    .attrs({ "data-attention": String(Boolean(attention)) })
    .children(
      h.span.class("app-outcome").children(note),
      h.span.class("app-count").children(label),
      ready !== undefined && target !== undefined && target > 0
        ? h.span
            .class("app-track")
            .attrs({ "aria-hidden": "true" })
            .children(
              ...(target <= 16
                ? Array.from({ length: target }, (_, i) =>
                    h.span.attrs({ "data-filled": String(i < ready) })
                  )
                : [
                    h.span
                      .attrs({ "data-filled": "true" })
                      .style({ flex: String(ready) }),
                    h.span.style({ flex: String(target - ready) }),
                  ])
            )
        : null
    );
};

export const WorkloadsList = <M>(
  h: Html.H<M>,
  sorted: readonly Group[],
  groups: readonly Group[],
  search: WorkloadsSearch,
  actionsFor: (group: Group) => Input<M>
) =>
  sorted.length === 0
    ? h.p
        .attrs({ role: "status" })
        .children(
          groups.length
            ? "No matching apps. Try clearing a filter."
            : "No apps observed."
        )
    : h.ul
        .class("app-list")
        .attrs({ "aria-label": "Apps" })
        .children(
          ...sorted.map((group) => {
            const { displayName } = workloadService(group);
            const needsContext =
              search.sort === "namespace" ||
              group.name.startsWith("ts-") ||
              groups.some(
                (other) =>
                  other !== group &&
                  workloadService(other).displayName === displayName
              );
            return h.li
              .key(identity(group))
              .children(
                h.div
                  .class("app-identity")
                  .children(
                    h.a
                      .attrs({ href: linkTo(group, search) })
                      .children(displayName),
                    needsContext
                      ? h.span.children(
                          displayName === group.name
                            ? group.namespace
                            : `${group.namespace} · ${group.name}`
                        )
                      : null
                  ),
                ReadinessLine(h, group),
                actionsFor(group)
              );
          })
        );

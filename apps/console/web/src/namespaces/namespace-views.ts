import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import type { NamespaceRow } from "./namespace-data.ts";

const countText = (count: number | null) =>
  count === null ? "Unavailable" : String(count);
const PodActivity = <M>(h: Html.H<M>, row: NamespaceRow) =>
  h.div.class("namespace-activity").children(
    ...(["ready", "pending", "failed"] as const).map((key) => {
      const count = row[key];
      return h.div.class(`namespace-${key}`).children(
        h.span.children(
          key[0]?.toUpperCase() + key.slice(1),
          " ",
          h.strong.children(countText(count))
        ),
        row.pods && count !== null
          ? h.span
              .class("namespace-track")
              .attrs({ "aria-hidden": "true" })
              .children(h.span.style({ width: `${(count / row.pods) * 100}%` }))
          : null,
        key === "ready" && row.unknownReadiness && count !== null
          ? h.span.children(`${row.unknownReadiness} unknown`)
          : null
      );
    })
  );

export const NamespaceList = <M>(
  h: Html.H<M>,
  visible: readonly NamespaceRow[],
  route: AppRoute
) =>
  h.ul
    .class("namespace-list")
    .attrs({ "aria-label": "Namespaces" })
    .children(
      ...visible.map((row) =>
        h.li.key(row.name).children(
          h.div.class("namespace-identity").children(
            h.a
              .attrs({
                href: AppRoute.Namespace.href({
                  params: { namespace: row.name },
                  search: route._tag === "Namespaces" ? route.search : {},
                }),
              })
              .children(row.name),
            row.phase === "Terminating"
              ? h.span.class("namespace-ending").children("Terminating")
              : null,
            h.span.children(
              `Pods ${countText(row.pods)} · Services ${countText(row.services)}`
            )
          ),
          row.pods === 0 ? null : PodActivity(h, row)
        )
      )
    );

export const NamespaceDetail = <M>(h: Html.H<M>, row: NamespaceRow) => {
  const search = { namespace: row.name };
  const labels = Object.entries(row.labels);
  return h.div
    .class("namespace-detail")
    .children(
      h.p.children(`${row.phase} · created ${localTimestamp(row.created)}`),
      h.section.children(
        h.h2.children(`Pods · ${countText(row.pods)}`),
        row.pods === 0
          ? h.p.children("No pods observed.")
          : PodActivity(h, row),
        row.pods
          ? h.p.children(
              "Ready counts pods with all containers ready. Pending and failed are separate phase counts."
            )
          : null,
        h.a
          .attrs({ href: AppRoute.Pods.href({ search }) })
          .children("Browse pods")
      ),
      h.section.children(
        h.h2.children(`Services · ${countText(row.services)}`),
        h.a
          .attrs({ href: AppRoute.Services.href({ search }) })
          .children("Browse services")
      ),
      h.details.children(
        h.summary.children(`Labels · ${labels.length}`),
        labels.length === 0
          ? h.p.children("No labels reported.")
          : h.dl.children(
              ...labels.flatMap(([key, value]) => [
                h.dt.children(key),
                h.dd.children(value),
              ])
            )
      )
    );
};

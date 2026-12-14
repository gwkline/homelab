import type { KnowledgeSearchResult } from "@homelab/api/knowledge";
import type { Html } from "effect/ui/html";

export const KnowledgeResults = <M>(
  h: Html.H<M>,
  result: KnowledgeSearchResult
) => {
  if (result._tag !== "available") {
    return null;
  }
  const { response } = result;
  if (response.hits.length === 0) {
    return h.p
      .attrs({ role: "status" })
      .class("knowledge-empty")
      .children(`No matching documents in ${response.namespace}.`);
  }
  return h.ol
    .attrs({ "aria-label": "Ranked knowledge search results" })
    .class("knowledge-results")
    .children(
      response.hits.map((hit) =>
        h.li.key(`${hit.sourceId}/${hit.fusedRank}`).children(
          h.article.class("knowledge-result").children(
            h.header
              .class("knowledge-result-heading")
              .children(
                h.h2.children(hit.title || "Untitled source"),
                h.span
                  .class("knowledge-rank")
                  .children(
                    `Rank ${hit.fusedRank} · ${hit.fusedScore.toFixed(3)}`
                  )
              ),
            h.p.class("knowledge-result-text").children(hit.text),
            h.p
              .class("knowledge-citation")
              .children(
                h.span.children(`${hit.sourceKind} · ${hit.sourceId}`),
                hit.sourcePath === null
                  ? null
                  : h.span.children(` · ${hit.sourcePath}`),
                hit.versionCommit === null
                  ? null
                  : h.span.children(` · ${hit.versionCommit}`),
                h.span.children(` · ${hit.versionStatus}`)
              ),
            hit.anchors.length === 0
              ? null
              : h.ul
                  .attrs({ "aria-label": "Cited locations" })
                  .class("knowledge-anchors")
                  .children(
                    hit.anchors.map((anchor, index) =>
                      h.li
                        .key(`${hit.fusedRank}/anchor/${index}`)
                        .children(
                          anchor.type === "heading"
                            ? anchor.value
                            : `Characters ${anchor.start}–${anchor.end}`
                        )
                    )
                  ),
            hit.sourceHref === null
              ? null
              : h.a
                  .attrs({
                    href: hit.sourceHref,
                    rel: "noreferrer",
                    target: "_blank",
                  })
                  .class("knowledge-source-link")
                  .children("Open cited source")
          )
        )
      )
    );
};

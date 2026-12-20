import type { KnowledgeSearchResponse } from "@homelab/api/knowledge";
import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

const sources = {
  file: "File",
  git: "Git",
  github: "GitHub",
  note: "Note",
  url: "URL",
  web: "Web",
} as const;

export const KnowledgeResults = <M>(
  h: Html.H<M>,
  response: KnowledgeSearchResponse
) => {
  if (response.hits.length === 0) {
    return null;
  }
  return h.ol
    .attrs({ "aria-label": "Ranked knowledge search results" })
    .class("knowledge-results")
    .children(
      response.hits.map((hit) =>
        h.li.key(`${hit.sourceId}/${hit.fusedRank}`).children(
          h.article.class("knowledge-result").children(
            h.div
              .class("knowledge-citation")
              .children(
                h.strong.children(sources[hit.sourceKind]),
                h.span.children(hit.sourcePath ?? hit.sourceId),
                hit.versionStatus === "current"
                  ? null
                  : h.strong.children(hit.versionStatus)
              ),
            h.h2.children(
              hit.sourceHref === null
                ? hit.title || "Untitled source"
                : h.a
                    .attrs({
                      "aria-label": `${hit.title || "Untitled source"} · Open cited source in a new tab`,
                      href: hit.sourceHref,
                      rel: "noreferrer",
                      target: "_blank",
                    })
                    .children(
                      hit.title || "Untitled source",
                      " ",
                      Icon(h, { name: "externalLink", size: "0.875rem" })
                    )
            ),
            h.p.class("knowledge-result-text").children(hit.text),
            h.div
              .class("knowledge-actions")
              .children(
                h.details.children(
                  h.summary.children("Source details"),
                  h.p.children(
                    `${response.namespace} · ${hit.sourceId} · ${hit.versionStatus}`
                  ),
                  hit.versionCommit === null
                    ? null
                    : h.p.children(`Commit ${hit.versionCommit}`),
                  hit.anchors.length === 0
                    ? null
                    : h.ul
                        .attrs({ "aria-label": "Cited locations" })
                        .children(
                          hit.anchors.map((anchor) =>
                            h.li.children(
                              anchor.type === "heading"
                                ? anchor.value
                                : `Characters ${anchor.start}–${anchor.end}`
                            )
                          )
                        ),
                  h.p.children(
                    `Rank ${hit.fusedRank} · Score ${hit.fusedScore.toFixed(3)}`
                  )
                )
              )
          )
        )
      )
    );
};

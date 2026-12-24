import type {
  KnowledgeSearchHit,
  KnowledgeSearchResponse,
} from "@homelab/api/knowledge";
import { Button } from "@homelab/design/Button";
import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

import { renderMarkdown } from "./markdown.ts";
import { httpUrl } from "./source-url.ts";

const sources = {
  file: "File",
  git: "Git",
  github: "GitHub",
  note: "Note",
  url: "URL",
  web: "Web",
} as const;

const keyOf = (hit: KnowledgeSearchHit) => `${hit.sourceId}/${hit.fusedRank}`;

const headingsOf = (hit: KnowledgeSearchHit) =>
  hit.anchors
    .flatMap((anchor) =>
      anchor.type === "heading" ? anchor.value.split(" > ") : []
    )
    .filter(Boolean);

const citationOf = (hit: KnowledgeSearchHit) =>
  [hit.sourcePath ?? hit.sourceId, ...headingsOf(hit)].join(" › ");

const offsetOf = (hit: KnowledgeSearchHit) =>
  hit.anchors.find((anchor) => anchor.type === "offset")?.start ??
  Number.MAX_SAFE_INTEGER;

const Excerpt = <M>(h: Html.H<M>, hit: KnowledgeSearchHit) => {
  const filename = hit.sourcePath?.split("/").at(-1) ?? "";
  const extension = /\.[^.]+$/u.exec(filename)?.[0]?.toLowerCase();
  const prose =
    extension === undefined ||
    [".md", ".mdx", ".markdown", ".txt"].includes(extension);
  return h.div
    .class("knowledge-result-body")
    .children(
      prose
        ? renderMarkdown(h, hit.text)
        : h.pre
            .class("knowledge-code-excerpt")
            .children(h.code.children(hit.text))
    );
};

const sourceContext = (hit: KnowledgeSearchHit) => {
  const url = httpUrl(hit.sourceHref);
  const isGitHub = url?.hostname === "github.com";
  const repo = isGitHub ? url.pathname.split("/").slice(1, 3).join("/") : null;
  const heading = headingsOf(hit).at(-1);
  if (isGitHub && url.pathname.toLowerCase().endsWith(".md") && heading) {
    const slug = heading
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{M}\p{N}_\s-]/gu, "")
      .trim()
      .replaceAll(/\s/gu, "-");
    if (slug) {
      url.hash = slug;
    }
  }
  return {
    href: url?.href,
    location:
      repo && hit.sourcePath ? `${repo} / ${citationOf(hit)}` : citationOf(hit),
  };
};

const ContextPanel = <M>(
  h: Html.H<M>,
  hit: KnowledgeSearchHit,
  hits: readonly KnowledgeSearchHit[]
) => {
  const { href, location } = sourceContext(hit);
  const passages = hits
    .filter(
      (passage) =>
        passage.sourceId === hit.sourceId &&
        passage.sourcePath === hit.sourcePath
    )
    .toSorted((a, b) => offsetOf(a) - offsetOf(b) || a.fusedRank - b.fusedRank);
  return h.section.class("knowledge-context-panel").children(
    h.h3.children("Source context"),
    h.p
      .class("knowledge-citation")
      .children(`${sources[hit.sourceKind]} · ${location}`),
    h.p
      .class("knowledge-citation")
      .children(
        hit.versionStatus,
        hit.versionCommit === null ? null : ` · Commit ${hit.versionCommit}`
      ),
    h.p.children(
      passages.length === 1
        ? "This is the only matched passage from this document."
        : "Matched passages from this document, in source order when available."
    ),
    h.div.class("knowledge-context-passages").children(
      passages.map((passage) => {
        const current = passage === hit;
        return h.div
          .key(keyOf(passage))
          .class("knowledge-context-passage")
          .attrs({ "aria-current": current ? "true" : undefined })
          .children(
            h.p
              .class("knowledge-citation")
              .children(
                [
                  ...(current ? ["Selected result"] : []),
                  ...headingsOf(passage),
                ].join(" › ")
              ),
            Excerpt(h, passage)
          );
      })
    ),
    href === undefined
      ? null
      : h.a
          .attrs({ href, rel: "noreferrer", target: "_blank" })
          .children(
            "Open full document ",
            Icon(h, { name: "externalLink", size: "0.875rem" })
          )
  );
};

export const KnowledgeResults = <M>(
  h: Html.H<M>,
  response: KnowledgeSearchResponse,
  contextKey: string | null,
  toggleContext: (key: string) => M
) => {
  if (response.hits.length === 0) {
    return null;
  }
  return h.ol
    .attrs({ "aria-label": "Ranked knowledge search results" })
    .class("knowledge-results")
    .children(
      response.hits.map((hit) => {
        const key = keyOf(hit);
        const isOpen = contextKey === key;
        return h.li.key(key).children(
          h.article.class("knowledge-result").children(
            h.div
              .class("knowledge-citation")
              .children(
                h.strong.children(sources[hit.sourceKind]),
                h.span
                  .class("knowledge-citation-location")
                  .children(
                    h.span.children(hit.sourcePath ?? hit.sourceId),
                    ...headingsOf(hit).map((heading) =>
                      h.span.children(" › ", heading)
                    )
                  ),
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
            Excerpt(h, hit),
            h.div.class("knowledge-actions").children(
              Button(h, {
                label: isOpen ? "Hide context" : "View in context",
                onClick: toggleContext(key),
                size: "sm",
                variant: "ghost",
              }),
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
            ),
            isOpen ? ContextPanel(h, hit, response.hits) : null
          )
        );
      })
    );
};

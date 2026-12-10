import { LogViewer } from "@homelab/design/LogViewer";
import type { LogLine } from "@homelab/design/LogViewer";
// The LogViewer's gallery entry (DS-33): a static fragment — the
// viewer's states are data, so every specimen renders from the
// caller's options without a clock or a stream of its own. The copy
// control is the page's composition, and the gallery says so beside
// the specimens.
import type { Html } from "effect/ui/html";

const lines: readonly LogLine[] = [
  { at: "12:00:01", text: "\u001B[32mready\u001B[0m: serving on :3100" },
  { at: "12:00:04", text: "\u001B[1minfo\u001B[22m reconcile loop started" },
  {
    at: "12:01:19",
    text: "\u001B[31merror\u001B[0m backoff 40s: connection refused",
  },
  { at: "12:01:20", text: "\u001B[33mwarn\u001B[0m retrying upstream" },
  { at: "12:02:00", text: "request served in 41ms" },
  { at: "12:02:01", text: "request served in 12ms" },
];

export const LogViewerGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "LogViewer" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("LogViewer")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "Following the tail, ANSI coloured, a literal search highlighted. The copy control is the page's own composition beside the viewer."
          ),
        LogViewer(h, {
          follow: true,
          label: "gallery log",
          lines,
          query: "request",
          window: 4,
        }),
        h.p
          .class("muted")
          .children("Paused at the top, wrapped to the panel's width:"),
        LogViewer(h, {
          follow: false,
          label: "gallery log, paused",
          lines,
          wrap: true,
        })
      )
    );

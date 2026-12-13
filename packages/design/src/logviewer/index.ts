import type { Html } from "effect/ui/html";
import { VirtualList } from "effect/ui/kit";

import { parseAnsiLine } from "./ansi.ts";

import "./logviewer.css";

// One log line as the caller holds it: the text as written (ANSI
// included) and, when the source knows it, the formatted time the
// caller rendered.
export interface LogLine {
  readonly at?: string | undefined;
  readonly text: string;
}

// The viewer's controls are the caller's state, both directions: what
// it renders now and the messages its controls emit. The viewer never
// owns a buffer, a clock, or a scroll position.
export interface LogViewerOptions<M> {
  // Following the tail: the newest lines are visible BY CONSTRUCTION —
  // the viewer renders the last `window` lines and names what the
  // window hides, so the newest arrival is always on screen and the
  // truncation is never silent. Off: the whole buffer renders.
  readonly follow?: boolean | undefined;
  readonly lines: readonly LogLine[];
  // The follow window's size, in lines. The caller knows the viewport;
  // the viewer does not.
  readonly window?: number | undefined;
  // Wrapped lines flow to the container's width. Unwrapped lines are
  // fixed-height rows, virtualised — ten thousand lines scroll at the
  // table's own smoothness — and scroll horizontally, because
  // wrapping a log line changes what it says.
  readonly wrap?: boolean | undefined;
  // The search text: literal, matched as a substring, highlighted —
  // never a regular expression, never injected.
  readonly query?: string | undefined;
  // Copy is the CALLER's composition: the landed CopyButton is a
  // bound component, so the page places it beside this viewer with
  // the raw buffer as its value — the paste is the log as it was
  // written, not as it was coloured. This viewer renders lines.
  readonly onToggleFollow?: ((follow: boolean) => M) | undefined;
  readonly onToggleWrap?: ((wrap: boolean) => M) | undefined;
  readonly label: string;
}

const RAW_HEIGHT = 20;
const RAW_OVERSCAN = 8;

// The span's class: a colour when the writer set one, bold when they
// set that, nothing for plain text — one branch at a time.
const spanClass = (span: ReturnType<typeof parseAnsiLine>[number]): string => {
  if (span.colour !== undefined) {
    return `ansi-${span.colour}`;
  }
  return span.bold ? "ansi-bold" : "";
};

// The highlight: a literal substring split, both halves kept, the
// match wrapped in the semantic mark. No regex, no case folding — a
// search the reader cannot predict is a search they cannot trust.
const highlighted = <M>(h: Html.H<M>, text: string, query: string) => {
  if (query === "" || !text.includes(query)) {
    return h.span.children(text);
  }
  const parts: { marked: boolean; text: string }[] = [];
  let rest = text;
  while (rest !== "" && rest.includes(query)) {
    const at = rest.indexOf(query);
    if (at > 0) {
      parts.push({ marked: false, text: rest.slice(0, at) });
    }
    parts.push({ marked: true, text: query });
    rest = rest.slice(at + query.length);
  }
  if (rest !== "") {
    parts.push({ marked: false, text: rest });
  }
  return h.span.children(
    ...parts.map((part) =>
      part.marked
        ? h.mark.class("log-highlight").children(part.text)
        : h.span.children(part.text)
    )
  );
};

// One line's spans: ANSI parsed once per render, colours as classes,
// the search applied to the parsed text.
const Line = <M>(
  h: Html.H<M>,
  line: LogLine,
  query: string,
  withTime: boolean
) =>
  h.div
    .class("log-line")
    .children(
      withTime && line.at !== undefined
        ? h.span.class("log-time").children(line.at)
        : null,
      ...parseAnsiLine(line.text).map((span) =>
        h.span.class(spanClass(span)).children(highlighted(h, span.text, query))
      )
    );

// The controls bar, when the caller listens at all: follow and wrap,
// pressed states honest, copy the page's own composition elsewhere.
const toolbarOf = <M>(
  h: Html.H<M>,
  state: {
    readonly follow: boolean;
    readonly onToggleFollow: ((follow: boolean) => M) | undefined;
    readonly onToggleWrap: ((wrap: boolean) => M) | undefined;
    readonly wrap: boolean;
  }
) => {
  const { follow, onToggleFollow, onToggleWrap, wrap } = state;
  if (onToggleFollow === undefined && onToggleWrap === undefined) {
    return null;
  }
  return h.div.class("log-toolbar").children(
    onToggleFollow === undefined
      ? null
      : h.button
          .attrs({
            "aria-pressed": follow ? "true" : "false",
            type: "button",
          })
          .class("log-toggle")
          .on("click", onToggleFollow(!follow))
          .children(follow ? "Following the tail" : "Paused at the top"),
    onToggleWrap === undefined
      ? null
      : h.button
          .attrs({
            "aria-pressed": wrap ? "true" : "false",
            type: "button",
          })
          .class("log-toggle")
          .on("click", onToggleWrap(!wrap))
          .children(wrap ? "Wrapped" : "Unwrapped")
  );
};

// The body's lines: an empty buffer is a sentence, wrapped lines
// flow, unwrapped lines virtualise. One branch per state, no nesting.
const linesOf = <M>(
  h: Html.H<M>,
  shown: readonly LogLine[],
  state: {
    readonly query: string;
    readonly wrap: boolean;
    readonly withTime: boolean;
  }
) => {
  if (shown.length === 0) {
    return [
      h.p
        .attr("role", "status")
        .class("log-empty")
        .children("No lines have arrived yet."),
    ];
  }
  if (state.wrap) {
    return shown.map((line) => Line(h, line, state.query, state.withTime));
  }
  return [
    VirtualList(h, {
      props: {
        count: shown.length,
        itemSize: RAW_HEIGHT,
        overscan: RAW_OVERSCAN,
      },
      view: (virtualList) =>
        virtualList.viewport(h.div.class("log-scroll")).children(
          virtualList.list(h.div).children(
            virtualList.items.map((index) => {
              const line = shown[index];
              if (line === undefined) {
                return h.div;
              }
              return virtualList.item({
                element: Line(h, line, state.query, state.withTime),
                index,
              });
            })
          )
        ),
    }),
  ];
};

// The log viewer (DS-33): virtualised in its fixed-height mode,
// wrapped by the caller's choice, following the tail by construction
// with the window named, ANSI-coloured from the terminal's own
// palette, the search literal and highlighted, and the copy the
// page's own composition.
export const LogViewer = <M>(h: Html.H<M>, options: LogViewerOptions<M>) => {
  const query = options.query ?? "";
  const wrap = options.wrap === true;
  const follow = options.follow === true;
  const windowSize = options.window ?? 200;
  const hidden =
    follow && options.lines.length > windowSize
      ? options.lines.length - windowSize
      : 0;
  const shown = follow ? options.lines.slice(-windowSize) : options.lines;
  const withTime = options.lines.some((line) => line.at !== undefined);

  const body = h.div
    .attrs({
      // A log is what role=log means: new arrivals announce politely
      // while following, and the label names what is speaking.
      "aria-label": options.label,
      "aria-live": follow ? "polite" : undefined,
      role: "log",
      tabindex: "0",
    })
    .class("log-viewer", wrap ? "log-wrapped" : "log-fixed");

  return h.section.class("log-panel").children(
    toolbarOf(h, {
      follow,
      onToggleFollow: options.onToggleFollow,
      onToggleWrap: options.onToggleWrap,
      wrap,
    }),
    body.children(
      hidden > 0
        ? h.p
            .attrs({ "aria-hidden": "true" })
            .class("log-truncated")
            .children(
              `Following the newest ${windowSize} lines — ${hidden} earlier lines are paused behind this window.`
            )
        : null,
      ...linesOf(h, shown, {
        query,
        withTime,
        wrap,
      })
    )
  );
};

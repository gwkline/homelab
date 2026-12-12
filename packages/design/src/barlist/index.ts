import type { Html } from "effect/ui/html";

import type { StatusKind } from "../status.ts";

// One ranked entry: the caller's label and value, with an optional
// status the shared vocabulary already knows how to paint. The value
// stays a number because the bar is scaled from it; the text is what
// the row actually says.
export interface BarListEntry {
  readonly label: string;
  readonly status?: StatusKind | undefined;
  readonly value: number;
}

export interface BarListOptions {
  // The sentence an empty ranking says instead of an empty box.
  readonly empty: string;
  readonly entries: readonly BarListEntry[];
  // The caller's full scale. A list that exceeds it is not clamped:
  // the longest bar fills the row and every number stays real.
  readonly maximum: number;
  // Formatting is the caller's decision, so counts, percentages and
  // bytes each keep the shape SP-27 gave them.
  readonly format?: ((value: number) => string) | undefined;
  // Names the list for assistive technology; absent when the
  // surrounding heading already does.
  readonly label?: string | undefined;
}

const defaultFormat = (value: number): string => `${value}`;

export const BarList = <M>(h: Html.H<M>, options: BarListOptions) => {
  if (options.entries.length === 0) {
    return h.p.class("barlist-empty", "muted").children(options.empty);
  }
  const format = options.format ?? defaultFormat;
  // The scale is the larger of the caller's maximum and the largest
  // entry: a caller that understates its scale still gets readable bars,
  // and no value is rewritten to fit. The row's value text always sits
  // beside the bar, so the bar never has to carry a number on its own.
  const scale = Math.max(
    options.maximum,
    ...options.entries.map((entry) => entry.value)
  );
  const shareOf = (value: number): number =>
    scale === 0 ? 0 : (value / scale) * 100;
  const list = h.ul.class("barlist");
  const named =
    options.label === undefined ? list : list.attr("aria-label", options.label);
  return named.children(
    options.entries.map((entry) =>
      h.li
        .key(entry.label)
        .class("barlist-row")
        .children(
          h.span.class("barlist-label").children(entry.label),
          h.span.class("barlist-value", "data").children(format(entry.value)),
          h.span
            .attrs({ "aria-hidden": "true" })
            .class("barlist-track")
            .children(
              h.span
                .attrs({
                  "aria-hidden": "true",
                  "data-status": entry.status,
                })
                .attr("style", `width:${shareOf(entry.value)}%`)
                .class("barlist-bar")
            )
        )
    )
  );
};

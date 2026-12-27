import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import { formatBytes } from "./storage-number-format.ts";

interface Entry {
  bytes: number;
  label: string;
  shortLabel?: string;
  href: string;
  id?: string;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const fullBox = { height: 100, left: 0, top: 0, width: 100 };

// Bisect near half the bytes on the longer axis. Keep each group contiguous
// in size order so the map and its keyboard-accessible key read the same way.
export const partition = (
  weights: readonly number[],
  box: Box = fullBox
): Box[] => {
  if (weights.length < 2) {
    return weights.length ? [box] : [];
  }
  const total = weights.reduce((sum, size) => sum + size, 0);
  let cut = 1;
  let sum = weights[0] ?? 0;
  while (cut < weights.length - 1) {
    const next = sum + (weights[cut] ?? 0);
    if (Math.abs(total / 2 - next) >= Math.abs(total / 2 - sum)) {
      break;
    }
    sum = next;
    cut += 1;
  }
  const wide = box.width * 1.65 >= box.height;
  const span = wide ? "width" : "height";
  const start = wide ? "left" : "top";
  const length = box[span] * (sum / total);
  return [
    ...partition(weights.slice(0, cut), { ...box, [span]: length }),
    ...partition(weights.slice(cut), {
      ...box,
      [span]: box[span] - length,
      [start]: box[start] + length,
    }),
  ];
};

export const spaceMap = <M>(
  h: Html.H<M>,
  entries: readonly Entry[],
  subject: string,
  options?: {
    controls: Input<M>;
    caption?: string | undefined;
    growth: boolean;
  }
) => {
  const ranked = entries
    .filter((item) => Number.isFinite(item.bytes) && item.bytes > 0)
    .toSorted((a, b) => b.bytes - a.bytes || a.label.localeCompare(b.label));
  if (!ranked.length && !options) {
    return null;
  }
  const amount = (bytes: number) =>
    options?.growth ? `+${formatBytes(bytes)}` : formatBytes(bytes);
  const visible = ranked.slice(0, ranked.length === 9 ? 9 : 8);
  const rest = ranked.slice(visible.length);
  if (rest.length) {
    visible.push({
      bytes: rest.reduce((sum, item) => sum + item.bytes, 0),
      href: "",
      label: `${rest.length} more`,
    });
  }
  const boxes = partition(visible.map((item) => item.bytes));
  const caption =
    options?.caption ??
    (ranked.length < entries.length
      ? `${ranked.length} of ${entries.length} sized by usage`
      : undefined);
  return h.section
    .class("space-map")
    .attrs({ "aria-label": subject })
    .children(
      h.div
        .class("space-map-heading")
        .children(
          h.h2.children(subject),
          options?.controls,
          caption ? h.p.children(caption) : null
        ),
      ranked.length
        ? h.div.class("space-map-body").children(
            ...visible.map(({ bytes, href, id, label, shortLabel }, index) => {
              const box = boxes[index];
              if (!box) {
                return null;
              }
              const size = amount(bytes);
              const tile = h.span
                .class("space-tile")
                .attrs({
                  "aria-hidden": "true",
                  style: `--x:${box.left / 100};--y:${box.top / 100};--w:${box.width / 100};--h:${box.height / 100}`,
                  title: `${label} · ${size}`,
                })
                .children(
                  h.span.children(
                    h.strong.children(shortLabel ?? label),
                    h.span.children(size)
                  )
                );
              const row = href ? h.a.attr("href", href) : h.summary;
              const key = row
                .key(id ?? (href || label))
                .class("space-key")
                .attrs({ "data-tone": String(index) })
                .children(
                  tile,
                  h.span.class("space-dot").attr("aria-hidden", "true"),
                  h.span.class("space-name").children(label),
                  h.strong.children(size)
                );
              return href
                ? key
                : h.details
                    .class("space-more")
                    .key("remaining")
                    .children(
                      key,
                      h.div.class("space-rest").children(
                        ...rest.map((item) =>
                          h.a
                            .key(item.id ?? item.href)
                            .attr("href", item.href)
                            .children(
                              h.span.class("space-name").children(item.label),
                              h.strong.children(amount(item.bytes))
                            )
                        )
                      )
                    );
            })
          )
        : null
    );
};

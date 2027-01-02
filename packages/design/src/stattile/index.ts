// The StatTile: one number with its name. The caller formats the value
// through the shared formatters and passes the text in, so a tile never
// invents a unit, a precision or a zero. The state is the freshness
// vocabulary's own word, derived by the page — the tile holds no clock —
// and the optional trend composes the landed Sparkline rather than
// drawing a second one.
//
// A SummaryStrip is a row of tiles the caller ordered, each optionally a
// link to its own detail. The strip never ranks the tiles; it only says
// whether each one is a drill-down.
import type { Html } from "effect/ui/html";

import type { FreshnessState } from "../freshness/index.ts";
import { Sparkline } from "../sparkline/index.ts";
import type { SparklineState } from "../sparkline/index.ts";
import type { StatusKind } from "../status.ts";
import { StatusBadge } from "../statusbadge/index.ts";

// The repo's mark for "the source does not know": never a guessed zero.
const ABSENT = "—";

// The freshness indicator keeps its word and status maps private, so the
// tile speaks the same words here. The words are the contract — a
// tile's colour only reinforces one of them.
const STATE_WORD: Readonly<Record<FreshnessState, string>> = {
  absent: "no data",
  denied: "permission denied",
  live: "live",
  reconnecting: "reconnecting",
  stale: "stale",
  unconfirmed: "not confirmed live",
};

const STATE_STATUS: Readonly<Record<FreshnessState, StatusKind>> = {
  absent: "neutral",
  denied: "danger",
  live: "ok",
  reconnecting: "warn",
  stale: "warn",
  unconfirmed: "info",
};

export interface StatTileOptions {
  readonly label: string;
  // The caller's formatted text. Undefined or blank is an honest absence
  // and renders the dash, not a zero the tile made up.
  readonly value?: string | undefined;
  // A unit that rides the value, such as "req/s" or "%", shown only when
  // there is a value to ride.
  readonly unit?: string | undefined;
  // The page's already-derived freshness state. No clock or threshold
  // enters the tile; the word is the whole meaning.
  readonly state?: FreshnessState | undefined;
  // The optional series, composed as the landed Sparkline.
  readonly trend?: SparklineState | undefined;
}

// A strip tile is a stat plus where its drill-down goes. The href is the
// caller's; an absent href leaves plain structure, never a dead link.
export interface SummaryTileOptions extends StatTileOptions {
  readonly href?: string | undefined;
}

export interface SummaryStripOptions {
  readonly label?: string | undefined;
  // The caller's order is the strip's order; the strip never sorts.
  readonly tiles: readonly SummaryTileOptions[];
}

export const StatTile = <M>(h: Html.H<M>, options: StatTileOptions) => {
  const { label, state, trend, unit, value } = options;
  const absent = value === undefined || value === "";
  const valueText = absent ? ABSENT : value;
  return h.div
    .attrs(state === undefined ? {} : { "data-freshness": state })
    .class("stat-tile")
    .children(
      h.div
        .class("stat-tile-head")
        .children(
          h.span.class("stat-tile-label").children(label),
          state === undefined
            ? null
            : StatusBadge(h, STATE_STATUS[state], STATE_WORD[state])
        ),
      h.div
        .class("stat-tile-value")
        .children(
          h.span.class("data", "stat-tile-number").children(valueText),
          !absent && unit !== undefined
            ? h.span.class("stat-tile-unit").children(unit)
            : null
        ),
      trend === undefined
        ? null
        : h.div
            .class("stat-tile-trend")
            .children(Sparkline(h, { label: `${label} trend`, state: trend }))
    );
};

const Tile = <M>(h: Html.H<M>, tile: SummaryTileOptions) => {
  const content = StatTile(h, tile);
  return h.li
    .key(tile.label)
    .class("summary-strip-item")
    .children(
      tile.href === undefined
        ? content
        : h.a
            .attr("href", tile.href)
            .class("summary-strip-link")
            .children(content)
    );
};

export const SummaryStrip = <M>(h: Html.H<M>, options: SummaryStripOptions) => {
  const list = h.ul.class("summary-strip");
  const named =
    options.label === undefined ? list : list.attr("aria-label", options.label);
  return named.children(options.tiles.map((tile) => Tile(h, tile)));
};

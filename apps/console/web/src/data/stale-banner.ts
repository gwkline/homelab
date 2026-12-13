// The stale banner every page shares: when the transport is down the
// page keeps its last-known data and says so — the banner names the
// state, never lets a blank page stand in for an outage, and always
// carries the data's own timestamp so freshness is the server's word.
import type { Html } from "effect/ui/html";

import type { Reading } from "./reading.ts";

const clockOf = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

// The down-state banner. With data: what happened plus what is being
// shown and how old it is. Without data: what happened, and nothing
// dressed up as content.
export const StaleBanner = <M>(
  h: Html.H<M>,
  reading: Reading<unknown>,
  what: string
) => {
  if (reading.state !== "down") {
    return null;
  }
  const lastKnown =
    reading.data !== null && reading.asOf !== null
      ? ` — showing the last known ${what} (as of ${clockOf(reading.asOf)})`
      : "";
  return h.p
    .attr("role", "alert")
    .class("stale-banner")
    .children(`The server is unreachable.${lastKnown}`);
};

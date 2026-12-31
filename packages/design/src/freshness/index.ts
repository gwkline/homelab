// The freshness indicator: the feed's own status word, the status colour
// that reinforces it, and the age of the data in the caller's words.
// Colour never carries the state alone — every state names its word.
//
// The page owns the clock. It advances the age on each tick it schedules
// and hands the new age in; the primitive never reads the wall clock,
// never schedules a timer, and never formats a relative time (that
// belongs with the other formatters). A missing age is an honest
// absence, never "0s ago".
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { StatusKind } from "../status.ts";

// The states the feed itself reports. "stale" and "absent" are not
// caller claims: the indicator derives them from the caller's age and
// threshold, so a stale feed cannot be dressed up as live.
export const freshnessSources = [
  "live",
  "reconnecting",
  "unconfirmed",
  "denied",
] as const;
export const FreshnessSource = Schema.Literals(freshnessSources);
export type FreshnessSource = typeof FreshnessSource.Type;

// The words the indicator can speak.
export const freshnessStates = [
  "live",
  "reconnecting",
  "unconfirmed",
  "stale",
  "denied",
  "absent",
] as const;
export const FreshnessState = Schema.Literals(freshnessStates);
export type FreshnessState = typeof FreshnessState.Type;

// The age of the data as the page measured it against its own tick. The
// page also renders `label` (through the shared formatters, where
// relative time belongs); this primitive only prints what it is given.
// `milliseconds` exists so the caller's stale threshold can be applied
// without parsing that label back into a number.
export interface FreshnessAge {
  readonly milliseconds: number;
  readonly label: string;
}

export interface FreshnessOptions<Message> {
  // Undefined when no age is known yet. The indicator then says so
  // rather than inventing a zero.
  readonly age?: FreshnessAge | undefined;
  readonly status: FreshnessSource;
  // The caller's staleness threshold, in milliseconds. The primitive
  // never chooses one; a slow page and a fast stream disagree honestly.
  readonly staleAfter: number;
  // The page's tick message type, named here so the caller's timer and
  // this render are typed against the same message. The primitive never
  // dispatches it or owns the timer, so it is optional: a caller that
  // renders a fixed age (the gallery) needs no clock at all.
  readonly tick?: Message | undefined;
}

// "Stale" is a threshold crossing, not an equality: at exactly the
// caller's threshold the data is still fresh, and it becomes stale only
// once its age is greater. A degraded source keeps its own word because
// that is the more useful fact: reconnecting and denied already explain
// why the age is growing.
export const freshnessStateOf = (
  status: FreshnessSource,
  age: FreshnessAge | undefined,
  staleAfter: number
): FreshnessState => {
  if (status === "denied") {
    return "denied";
  }
  if (status === "reconnecting" || status === "unconfirmed") {
    return status;
  }
  if (age === undefined) {
    return "absent";
  }
  return age.milliseconds > staleAfter ? "stale" : "live";
};

const STATE_WORD: Readonly<Record<FreshnessState, string>> = {
  absent: "no data",
  denied: "permission denied",
  live: "live",
  reconnecting: "reconnecting",
  stale: "stale",
  unconfirmed: "not confirmed live",
};

// The landed status vocabulary: ok for fresh data, warn for the two
// states that mean "look at this", danger for a refusal, neutral when
// there is nothing to claim.
const STATE_STATUS: Readonly<Record<FreshnessState, StatusKind>> = {
  absent: "neutral",
  denied: "danger",
  live: "ok",
  reconnecting: "warn",
  stale: "warn",
  unconfirmed: "info",
};

export const Freshness = <Message>(
  h: Html.H<Message>,
  options: FreshnessOptions<Message>
) => {
  const { age, staleAfter, status } = options;
  const state = freshnessStateOf(status, age, staleAfter);
  return h.p
    .attrs({ "data-freshness": state })
    .class("freshness")
    .children(
      h.span
        .attrs({ "data-status": STATE_STATUS[state] })
        .class("status")
        .children(
          h.span.attrs({ "aria-hidden": "true" }).class("status-dot"),
          STATE_WORD[state]
        ),
      age === undefined
        ? null
        : h.span.class("freshness-age").children(`· ${age.label}`)
    );
};

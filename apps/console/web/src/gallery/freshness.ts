// The Freshness indicator gallery entry: every state the primitive can
// speak, with live shown at two ages so the ticking label is visibly the
// caller's data, all under the shell's theme toggle. The ages are fixed
// here because the gallery is a still render; a page advances them on
// its own tick.
import { Freshness } from "@homelab/design/Freshness";
import type { FreshnessAge, FreshnessOptions } from "@homelab/design/Freshness";
import type { Html } from "effect/ui/html";

const STALE_AFTER = 60_000;

const age = (milliseconds: number, label: string): FreshnessAge => ({
  label,
  milliseconds,
});

const example = <M>(
  h: Html.H<M>,
  label: string,
  options: FreshnessOptions<M>
) => h.div.children(h.p.class("muted").children(label), Freshness(h, options));

export const FreshnessGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Freshness" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Freshness")),
      h.div.class("panel-body").children(
        example(h, "Live, just arrived", {
          age: age(12_000, "12s ago"),
          staleAfter: STALE_AFTER,
          status: "live",
        }),
        example(h, "Live, still inside the threshold", {
          age: age(45_000, "45s ago"),
          staleAfter: STALE_AFTER,
          status: "live",
        }),
        example(h, "Reconnecting", {
          age: age(90_000, "1m 30s ago"),
          staleAfter: STALE_AFTER,
          status: "reconnecting",
        }),
        example(h, "Stale past the caller's threshold", {
          age: age(300_000, "5m ago"),
          staleAfter: STALE_AFTER,
          status: "live",
        }),
        example(h, "Denied", {
          age: age(300_000, "5m ago"),
          staleAfter: STALE_AFTER,
          status: "denied",
        }),
        example(h, "No data yet", {
          staleAfter: STALE_AFTER,
          status: "live",
        })
      )
    );

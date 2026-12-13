import { InlineAlert } from "@homelab/design/InlineAlert";
import type { Html } from "effect/ui/html";

// Keep a partial reading visible and name only the missing optional facts.
export const PartialDataWarning = <M>(
  h: Html.H<M>,
  fields: readonly string[]
) =>
  fields.length === 0
    ? null
    : InlineAlert(h, {
        kind: "warn",
        reason: `Some optional machine data is unavailable: ${fields.join(", ")}. Available facts remain shown.`,
      });

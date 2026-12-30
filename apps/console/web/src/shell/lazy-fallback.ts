import type { Html } from "effect/ui/html";

import { ReloadLink } from "./reload-link.ts";

export const lazyFallback = <M>(
  h: Html.H<M>,
  state: { readonly _tag: string },
  href?: string
) => {
  const failed = state._tag === "Failure";
  return h.p
    .attr("role", failed ? "alert" : "status")
    .children(
      ...(failed
        ? ["Page failed. ", ReloadLink(h, "Reload", href)]
        : ["Opening page…"])
    );
};

import type { Html } from "effect/ui/html";

import { ReloadLink } from "../shell/reload-link.ts";

// A read that fails before its first value is not retried by the transport,
// so the page has to offer the reload.
export const ConnectionFailure = <M>(
  h: Html.H<M>,
  message: string,
  href: string
) =>
  h.p
    .attr("role", "alert")
    .children(`${message} `, ReloadLink(h, "Retry", href));

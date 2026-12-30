import type { Html } from "effect/ui/html";

// A read that fails before its first value is not retried by the transport,
// so the page has to offer the reload. rel="external" keeps the router from
// treating a link to the current page as a no-op.
export const ConnectionFailure = <M>(h: Html.H<M>, message: string) =>
  h.p
    .attr("role", "alert")
    .children(
      `${message} `,
      h.a
        .attrs({ href: globalThis.location.href, rel: "external" })
        .children("Retry")
    );

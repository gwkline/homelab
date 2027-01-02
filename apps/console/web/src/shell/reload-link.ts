import type { Html } from "effect/ui/html";

// rel="external" keeps the router from treating a link to the current page as
// a no-op; a fragment in the href would only jump within the page. Panel pages
// pass their own href, since beside Chat the location is the chat's.
export const ReloadLink = <M>(
  h: Html.H<M>,
  label: string,
  href = `${globalThis.location.pathname}${globalThis.location.search}`
) => h.a.attrs({ href, rel: "external" }).children(label);

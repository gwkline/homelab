import type { Html } from "effect/ui/html";

// rel="external" keeps the router from treating a link to the current page as
// a no-op; a fragment in the href would only jump within the page.
export const ReloadLink = <M>(h: Html.H<M>, label: string) => {
  const { pathname, search } = globalThis.location;
  return h.a
    .attrs({ href: `${pathname}${search}`, rel: "external" })
    .children(label);
};

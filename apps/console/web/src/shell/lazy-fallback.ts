import type { Html } from "effect/ui/html";

export const lazyFallback = <M>(
  h: Html.H<M>,
  state: { readonly _tag: string }
) => {
  const failed = state._tag === "Failure";
  return h.p
    .attr("role", failed ? "alert" : "status")
    .children(failed ? "Page failed. Reload." : "Opening page…");
};

import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const focusVolume = Mount.make("FocusVolume", {}, (node: HTMLElement) =>
  Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop))
);

// A refresh can change the size ranking, and a new range changes the URL.
// Find the volume by identity even if it moved into or out of the group.
export const returnToVolume = (namespace: string, claim: string) => {
  requestAnimationFrame(() => {
    const page = document.querySelector<HTMLElement>(".storage-page");
    if (!page || page.querySelector("#storage-detail-title")) {
      return;
    }
    const links = page.querySelectorAll<HTMLAnchorElement>("a[href]");
    for (const link of links) {
      const url = new URL(link.href);
      if (
        url.pathname === location.pathname &&
        url.searchParams.get("claim") === claim &&
        url.searchParams.get("namespace") === namespace
      ) {
        const group = link.closest<HTMLDetailsElement>("details.space-more");
        if (group) {
          group.open = true;
        }
        if (link.getClientRects().length > 0) {
          link.focus();
          link.scrollIntoView({ block: "nearest" });
          return;
        }
      }
    }
    page.closest("main")?.focus();
  });
};

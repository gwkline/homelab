import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

import type { AppRoute } from "../registry/routes.ts";

export const focusVolume = Mount.make("FocusVolume", {}, (node: HTMLElement) =>
  Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop))
);

// A refresh can change the size ranking, and a new range changes the URL.
// Find the volume by identity even if it moved into or out of the group.
export const returnToVolume = (
  namespace: string,
  claim: string,
  node: string | undefined,
  route: AppRoute
) => {
  const preferRow =
    route._tag === "Storage" && route.search.returnTo === "volume-row";
  requestAnimationFrame(() => {
    const page = document.querySelector<HTMLElement>(".storage-page");
    if (!page || page.querySelector("#storage-detail-title")) {
      return;
    }
    const links = page.querySelectorAll<HTMLAnchorElement>("a[href]");
    const matching = [...links].flatMap((link) => {
      const url = new URL(link.href);
      if (
        url.pathname !== location.pathname ||
        url.searchParams.get("claim") !== claim ||
        url.searchParams.get("namespace") !== namespace
      ) {
        return [];
      }
      return [
        {
          exact: url.searchParams.get("node") === (node ?? null),
          link,
          row: preferRow && link.closest(".storage-machine") !== null,
        },
      ];
    });
    const ordered = matching.toSorted(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        Number(b.row && b.exact) - Number(a.row && a.exact)
    );
    for (const { link } of ordered) {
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
    page.closest("main")?.focus();
  });
};

import { Effect, Stream } from "effect";
import { Router } from "effect/ui";

import { panelLocationOf } from "./workspace-state.ts";

// Keep only the link identity. A return visit mounts fresh DOM and may
// render a different link for the same destination at the new width.
const focusedLink = (main: HTMLElement | null) => {
  const link = document.activeElement;
  return link instanceof HTMLAnchorElement &&
    main?.contains(link) &&
    link.matches(":focus-visible")
    ? link.href
    : undefined;
};

const restoreLink = (main: HTMLElement, href: string) => {
  const observer = new MutationObserver(() => restore());
  const controller = new AbortController();
  const cancel = () => {
    observer.disconnect();
    controller.abort();
  };
  const restore = () => {
    const active = document.activeElement;
    if (active !== document.body && active !== main) {
      cancel();
      return;
    }
    const link = [...main.querySelectorAll<HTMLAnchorElement>("a[href]")].find(
      (item) => item.href === href && item.getClientRects().length > 0
    );
    if (link) {
      cancel();
      link.focus({ preventScroll: true });
      link.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
  // A live inventory may no longer contain the previous row. Stop waiting
  // before the next user interaction can be displaced by a late update.
  const options = { signal: controller.signal };
  document.addEventListener("keydown", cancel, options);
  document.addEventListener("pointerdown", cancel, options);
  AbortSignal.timeout(3000).addEventListener("abort", cancel, options);
  observer.observe(main, { childList: true, subtree: true });
  restore();
  return cancel;
};

// The router restores the window. The console scrolls inside its shell and
// the desktop Machines table can also have its own scroll position.
export const restoreShellScroll = (container: Element) =>
  Effect.gen(function* () {
    const router = yield* Router.Router;
    const positions = new Map<
      number,
      { main: number; table: number; href: string | undefined }
    >();
    const main = () => container.querySelector<HTMLElement>("#main");
    const table = () =>
      container.querySelector<HTMLElement>(".machines-wide .table-viewport");
    let cancelFocus: (() => void) | undefined;
    yield* Effect.addFinalizer(() => Effect.sync(() => cancelFocus?.()));
    let active: Router.Location | undefined = router.location();
    let panel = panelLocationOf(active);
    let panelChanged = false;

    yield* Stream.runForEach(router.changes, (next) =>
      Effect.sync(() => {
        const nextPanel = panelLocationOf(next, panel);
        panelChanged ||= nextPanel !== panel;
        panel = nextPanel;
        if (active !== undefined && panelChanged) {
          cancelFocus?.();
          positions.delete(active.index);
          positions.set(active.index, {
            href: focusedLink(main()),
            main: main()?.scrollTop ?? 0,
            table: table()?.scrollTop ?? 0,
          });
          active = undefined;
          if (positions.size > 50) {
            const oldest = positions.keys().next().value;
            if (oldest !== undefined) {
              positions.delete(oldest);
            }
          }
        }
      })
    ).pipe(Effect.forkScoped({ startImmediately: true }));

    yield* Stream.runForEach(router.settled, ({ location, scroll }) =>
      Effect.sync(() => {
        active = location;
        const changed = panelChanged;
        panelChanged = false;
        if (!(scroll && changed)) {
          return;
        }
        const saved =
          location.action === "pop" ? positions.get(location.index) : undefined;
        if (location.action !== "pop") {
          positions.delete(location.index);
        }
        if (location.hash === "" || saved !== undefined) {
          main()?.scrollTo({ top: saved?.main ?? 0 });
          table()?.scrollTo({ top: saved?.table ?? 0 });
          const region = main();
          if (region && saved?.href) {
            cancelFocus = restoreLink(region, saved.href);
          }
        }
      })
    ).pipe(Effect.forkScoped({ startImmediately: true }));
  });

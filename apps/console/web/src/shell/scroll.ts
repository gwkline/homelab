import { Effect, Stream } from "effect";
import { Router } from "effect/ui";

const pathOf = (url: string) => url.split(/[?#]/u, 1)[0];

// The router restores the window. The console scrolls inside its shell and
// the desktop Machines table can also have its own scroll position.
export const restoreShellScroll = (container: Element) =>
  Effect.gen(function* () {
    const router = yield* Router.Router;
    const positions = new Map<number, { main: number; table: number }>();
    const main = () => container.querySelector<HTMLElement>("main");
    const table = () =>
      container.querySelector<HTMLElement>(".machines-wide .table-viewport");
    let active: Router.Location | undefined = router.location();

    yield* Stream.runForEach(router.changes, (next) =>
      Effect.sync(() => {
        if (
          active !== undefined &&
          (active.index !== next.index ||
            pathOf(active.url) !== pathOf(next.url))
        ) {
          positions.delete(active.index);
          positions.set(active.index, {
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
        if (!scroll) {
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
        }
      })
    ).pipe(Effect.forkScoped({ startImmediately: true }));
  });

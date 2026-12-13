import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Dismissal } from "effect/ui/kit";

export const menuOverlayMessages = {
  ReleasedPointer: {
    outside: Schema.Boolean,
    value: Schema.NullOr(Schema.String),
  },
  RequestedClose: {},
};

const MenuOverlayMessage = UiSchema.TaggedEnum(menuOverlayMessages);

// A held press on the trigger can pick an item on release. A short release
// or one over the trigger itself leaves the menu open for a normal click.
const trackRelease = (
  root: Document | ShadowRoot,
  popup: HTMLElement,
  anchor: HTMLElement | null,
  signal: AbortSignal,
  send: (message: ReturnType<typeof MenuOverlayMessage.ReleasedPointer>) => void
) => {
  const openedAt = performance.now();
  const release = (event: Event) => {
    if (!(event instanceof MouseEvent) || event.button !== 0) {
      return;
    }
    root.removeEventListener("mouseup", release);
    const path = event.composedPath();
    const inside = path.includes(popup);
    const { target } = event;
    const item =
      target instanceof Element
        ? target.closest<HTMLElement>("[data-value]")
        : null;
    send(
      MenuOverlayMessage.ReleasedPointer({
        outside: !inside && !path.includes(anchor ?? popup),
        value:
          inside && event.timeStamp - openedAt >= 200
            ? (item?.dataset.value ?? null)
            : null,
      })
    );
  };
  root.addEventListener("mouseup", release, { signal });
};

// The kit supplies positioning and dismissal. This mount moves focus with
// the active item and lets Tab continue from the trigger's place in the page.
export const TrackMenuFocus = Mount.makeStream(
  "TrackMenuFocus",
  {
    args: Schema.Struct({
      activeId: Schema.NullOr(Schema.String),
      anchorId: Schema.String,
      held: Schema.Boolean,
      keyboard: Schema.Boolean,
    }),
  },
  (popup: HTMLElement, args, changes) =>
    Stream.merge(
      Dismissal.trackDismissal(popup, {
        insideSelector: `[id="${args.anchorId}"]`,
      }).pipe(Stream.map(() => MenuOverlayMessage.RequestedClose())),
      Stream.callback<typeof MenuOverlayMessage.Type>((queue) => {
        const controller = new AbortController();
        const localRoot = popup.getRootNode();
        const root =
          localRoot instanceof ShadowRoot ? localRoot : popup.ownerDocument;
        const element = (id: string) =>
          root.querySelector<HTMLElement>(`[id="${id}"]`);
        const anchor = element(args.anchorId);

        const focus = ({ activeId, keyboard }: typeof args) => {
          const item = activeId === null ? null : element(activeId);
          (item ?? popup).focus({ preventScroll: true });
          if (keyboard) {
            item?.scrollIntoView({ block: "nearest" });
          }
        };
        const tab = (event: KeyboardEvent) => {
          if (
            event.key !== "Tab" ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          ) {
            return;
          }
          // Remove the menu from sequential focus until the next render hides it.
          popup.inert = true;
          anchor?.focus({ preventScroll: true });
          if (event.shiftKey) {
            event.preventDefault();
          }
          Queue.offerUnsafe(queue, MenuOverlayMessage.RequestedClose());
        };
        return Effect.acquireRelease(
          Effect.sync(() => {
            popup.addEventListener("keydown", tab, {
              signal: controller.signal,
            });
            if (args.held) {
              trackRelease(root, popup, anchor, controller.signal, (message) =>
                Queue.offerUnsafe(queue, message)
              );
            }
            focus(args);
          }).pipe(
            Effect.tap(() =>
              Effect.forkScoped(
                Stream.runForEach(changes, (next) =>
                  Effect.sync(() => focus(next))
                )
              )
            )
          ),
          () =>
            Effect.sync(() => {
              controller.abort();
              popup.inert = false;
              const focused = root.activeElement;
              if (
                focused === null ||
                focused === popup.ownerDocument.body ||
                popup.contains(focused)
              ) {
                anchor?.focus({ preventScroll: true });
              }
            })
        );
      })
    )
);

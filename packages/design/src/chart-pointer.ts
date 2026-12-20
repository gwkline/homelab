// Pointer coordinates are viewport-relative. The plot can be scaled, inset
// inside a card or horizontally scrolled on a phone.
export const chartPointer =
  <M>(
    selector: string,
    from: number,
    to: number,
    emit: ((at: number) => M) | undefined
  ) =>
  ({ x, y }: { readonly x: number; readonly y: number }) => {
    const box = globalThis.document
      ?.elementFromPoint(x, y)
      ?.closest(selector)
      ?.getBoundingClientRect();
    if (!box?.width || !emit) {
      return;
    }
    const fraction = (x - box.left) / box.width;
    return emit(from + fraction * (to - from));
  };

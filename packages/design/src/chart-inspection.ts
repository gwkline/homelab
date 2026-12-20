// Refreshes can replace the entire sampling window. A cursor belongs to
// a particular observation and expires when that observation disappears.
export const selectedSample = (
  timestamps: readonly number[],
  at: number | null | undefined
) => (at !== null && at !== undefined && timestamps.includes(at) ? at : null);

export const chartKey =
  <M>(
    timestamps: readonly number[],
    selected: number | null,
    emit: (at: number | null) => M,
    onDismiss?: () => M
  ) =>
  ({ key }: { readonly key: string }) => {
    if (key === "Escape") {
      return selected === null && onDismiss ? onDismiss() : emit(null);
    }
    if (key === "Home") {
      return emit(timestamps[0] ?? null);
    }
    if (key === "End") {
      return emit(timestamps.at(-1) ?? null);
    }
    if (key !== "ArrowLeft" && key !== "ArrowRight") {
      return;
    }
    const forward = key === "ArrowRight";
    const initial = forward ? -1 : timestamps.length;
    const index = selected === null ? initial : timestamps.indexOf(selected);
    const next = forward
      ? Math.min(index + 1, timestamps.length - 1)
      : Math.max(index - 1, 0);
    return emit(timestamps[next] ?? null);
  };

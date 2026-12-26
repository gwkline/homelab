export interface DiffPart {
  readonly changed: boolean;
  readonly text: string;
}

// Marks the words of each side that are not part of the two outputs' longest
// common subsequence.
export const wordDiff = (left: string, right: string) => {
  const a = left.split(/(?<=\s)/u);
  const b = right.split(/(?<=\s)/u);
  const same = (i: number, j: number) => a[i]?.trim() === b[j]?.trim();
  const lengths = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0)
  );
  const at = (i: number, j: number) => lengths[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const row = lengths[i];
      if (row) {
        row[j] = same(i, j)
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
      }
    }
  }
  const before: DiffPart[] = [];
  const after: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j)) {
      before.push({ changed: false, text: a[i] ?? "" });
      after.push({ changed: false, text: b[j] ?? "" });
      i += 1;
      j += 1;
    } else if (
      j >= b.length ||
      (i < a.length && at(i + 1, j) >= at(i, j + 1))
    ) {
      before.push({ changed: true, text: a[i] ?? "" });
      i += 1;
    } else {
      after.push({ changed: true, text: b[j] ?? "" });
      j += 1;
    }
  }
  return { after, before };
};

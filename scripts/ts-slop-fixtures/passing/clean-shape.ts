// The clean counterpart to complexity and file-length: few decisions,
// well under both budgets.
export const tally = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

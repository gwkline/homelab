// The script's console contract, kept so the workflow's log reads the same:
// one plan line per package, then one deleted line per package when the run
// actually deletes. A package without a latest tag is left alone and says so.
export const formatPlanLine = (
  packageName: string,
  versions: number,
  kept: number,
  removed: number
): string =>
  `${packageName}: ${versions} versions, keep ${kept}, delete ${removed}`;

export const formatNoLatestLine = (packageName: string): string =>
  `${packageName}: no latest tag; leaving it alone`;

export const formatDeletedLine = (packageName: string, count: number): string =>
  `${packageName}: deleted ${count}`;

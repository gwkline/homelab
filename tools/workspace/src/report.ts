import type { RepoReport, RepoResult } from "./repos.ts";

// The lines the old library printed. A failed clone printed "cloning" first
// and then the error; a failed pull printed "updating" and then the warning,
// so a report keeps both lines for the caller to print in order.
const lines = (result: RepoResult): readonly string[] => {
  if (result.action === "clone") {
    const cloning = `[workspace] cloning ${result.url}`;
    return result.outcome === "succeeded"
      ? [cloning]
      : [
          cloning,
          `[workspace] ERROR: clone failed for ${result.url} (private? check the github-token secret)`,
        ];
  }
  const updating = `[workspace] updating ${result.name}`;
  return result.outcome === "succeeded"
    ? [updating]
    : [
        updating,
        `[workspace] WARN: pull failed for ${result.name}, keeping existing copy`,
      ];
};

export const formatSyncReport = (report: RepoReport): readonly string[] =>
  report.results.flatMap(lines);

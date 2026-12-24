import type { RepoOperation, RepoReport, RepoResult } from "./repos.ts";

export const formatRepoStart = (operation: RepoOperation): string =>
  operation.action === "clone"
    ? `[workspace] cloning ${operation.url}`
    : `[workspace] updating ${operation.name}`;

export const formatRepoFailure = (result: RepoResult): string | undefined => {
  if (result.outcome === "succeeded") {
    return undefined;
  }
  return result.action === "clone"
    ? `[workspace] ERROR: clone failed for ${result.url} (private? check the github-token secret)`
    : `[workspace] WARN: pull failed for ${result.name}, keeping existing copy`;
};

export const formatSyncReport = (report: RepoReport): readonly string[] =>
  report.results.flatMap((result) => {
    const start = formatRepoStart(result);
    const failure = formatRepoFailure(result);
    return failure === undefined ? [start] : [start, failure];
  });

import { Array as Arr, Match, Option } from "effect";

import type { RepoOperation, RepoReport, RepoResult } from "./repos.ts";

export const formatRepoStart = (operation: RepoOperation): string =>
  Match.value(operation).pipe(
    Match.when({ action: "clone" }, ({ url }) => `[workspace] cloning ${url}`),
    Match.orElse(({ name }) => `[workspace] updating ${name}`)
  );

const repoFailure = (result: RepoResult): Option.Option<string> =>
  Match.value(result).pipe(
    Match.when({ outcome: "succeeded" }, () => Option.none()),
    Match.when({ action: "clone" }, ({ url }) =>
      Option.some(
        `[workspace] ERROR: clone failed for ${url} (private? check the github-token secret)`
      )
    ),
    Match.orElse(({ name }) =>
      Option.some(
        `[workspace] WARN: pull failed for ${name}, keeping existing copy`
      )
    )
  );

export const formatRepoFailure = (result: RepoResult): string | undefined =>
  Option.getOrUndefined(repoFailure(result));

export const formatSyncReport = (report: RepoReport): readonly string[] =>
  Arr.flatMap((result: RepoResult) => {
    const start = formatRepoStart(result);
    return Option.match(repoFailure(result), {
      onNone: () => [start],
      onSome: (failure) => [start, failure],
    });
  })(report.results);

// Durable GitHub issue collector: each tick polls allowlisted repos and adds
// the queued label to eligible issues — that label is the Run's ledger record.
//
// Issue titles and bodies are untrusted. Eligibility reads only number, state,
// labels, author_association, updated_at and the pull_request flag; titles
// reach stdout only truncated and JSON-encoded. See README.md for the full
// behavior matrix.
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";
import { FetchHttpClient } from "effect/http";

import { createTokenService } from "../github-app/token-service.ts";
import type { PermissionRequest } from "../github-app/token-service.ts";
import {
  ConfigError,
  configFromEnv,
  FACTORY_LIFECYCLE_LABELS,
  runIdempotencyKey,
} from "./config.ts";
import type { CollectorConfig } from "./config.ts";
import { makeGitHubClient } from "./github-client.ts";
import type { CollectorClient, IssueRef } from "./github-client.ts";
import { githubError } from "./github-errors.ts";
import type { GitHubError } from "./github-errors.ts";

// Reads plus the one ledger write (adding the queued label); see
// docs/github-app.md.
const COLLECTOR_PERMISSIONS: PermissionRequest = {
  contents: "read",
  issues: "write",
  metadata: "read",
};

export interface SkipCounts {
  "already-run": number;
  closed: number;
  duplicate: number;
  "not-collaborator": number;
  "not-eligible-label": number;
  "not-found": number;
  "pull-request": number;
}

type SkipReason = Exclude<keyof SkipCounts, never>;

const skipReasons = (): SkipCounts => ({
  "already-run": 0,
  closed: 0,
  duplicate: 0,
  "not-collaborator": 0,
  "not-eligible-label": 0,
  "not-found": 0,
  "pull-request": 0,
});

export interface TickResult {
  errors: string[];
  /** ISO cursor for the next tick; null when it must not advance. */
  nextSince: string | null;
  queued: number;
  reposOk: number;
  seen: number;
  skipped: SkipCounts;
  wouldQueue: number;
}

interface TickState {
  capOrError: boolean;
  errors: string[];
  queued: number;
  skipped: SkipCounts;
  wouldQueue: number;
}

const fail = Effect.fnUntraced(function* fail(
  state: TickState,
  repo: string,
  message: string
) {
  yield* Console.error(`[collector] ${repo}: ${message}`);
  state.errors.push(`${repo}: ${message}`);
  state.capOrError = true;
});

// Truncate, then JSON-encode, so control characters and quotes can never
// break the log line.
const logTitle = (title: string): string => JSON.stringify(title.slice(0, 80));

const latest = (a: string | null, b: string): string | null => {
  if (a === null || Date.parse(b) > Date.parse(a)) {
    return b;
  }
  return a;
};

const TRUSTED_AUTHOR_ASSOCIATIONS: ReadonlySet<string> = new Set([
  "COLLABORATOR",
  "MEMBER",
  "OWNER",
]);

const classifySkip = (
  config: CollectorConfig,
  issue: IssueRef
): SkipReason | null => {
  if (issue.isPullRequest) {
    return "pull-request";
  }
  if (issue.state !== "open") {
    return "closed";
  }
  if (
    config.eligibilityLabel !== null &&
    !issue.labels.includes(config.eligibilityLabel)
  ) {
    return "not-eligible-label";
  }
  // The issue body becomes the agent's task. On a public repo anyone can
  // author one, so a collaborator's label alone is not enough.
  if (!TRUSTED_AUTHOR_ASSOCIATIONS.has(issue.authorAssociation)) {
    return "not-collaborator";
  }
  const labelSet = new Set(issue.labels);
  for (const lifecycle of FACTORY_LIFECYCLE_LABELS) {
    if (labelSet.has(lifecycle)) {
      return "already-run";
    }
  }
  return null;
};

const queueCandidate = Effect.fnUntraced(function* queueCandidate(
  config: CollectorConfig,
  client: CollectorClient,
  repo: string,
  issue: IssueRef,
  state: TickState
) {
  // The listing can be seconds stale: re-read so an issue claimed or closed
  // meanwhile is not queued again.
  const recheck = yield* Effect.result(client.getIssue(repo, issue.number));
  if (recheck._tag === "Failure") {
    if (recheck.failure.status === 404) {
      state.skipped["not-found"] += 1;
      return;
    }
    yield* fail(
      state,
      repo,
      `recheck failed for #${issue.number} (${recheck.failure.message})`
    );
    return;
  }
  const fresh = recheck.success;
  if (fresh === null) {
    state.skipped["not-found"] += 1;
    return;
  }
  const freshSkip = classifySkip(config, fresh);
  if (freshSkip !== null) {
    state.skipped[freshSkip] += 1;
    return;
  }

  const key = runIdempotencyKey(
    repo,
    fresh.number,
    config.defaultProfile,
    config.ruleVersion
  );
  const detail = `title=${logTitle(fresh.title)} profile=${config.defaultProfile} rule=${config.ruleVersion} key=${key}`;
  if (config.dryRun) {
    state.wouldQueue += 1;
    yield* Console.log(
      `[collector] ${repo}#${fresh.number}: would create Run (dry run) ${detail}`
    );
    return;
  }
  const queued = yield* Effect.result(
    client.addLabels(repo, fresh.number, [config.queuedLabel])
  );
  if (queued._tag === "Failure") {
    yield* fail(
      state,
      repo,
      `queue failed for #${fresh.number} (${queued.failure.message})`
    );
    return;
  }
  state.queued += 1;
  yield* Console.log(
    `[collector] ${repo}#${fresh.number}: Run created (queued) ${detail}`
  );
});

export const collectTick = Effect.fnUntraced(function* collectTick(
  config: CollectorConfig,
  client: CollectorClient
): Effect.fn.Return<TickResult> {
  const state: TickState = {
    capOrError: false,
    errors: [],
    queued: 0,
    skipped: skipReasons(),
    wouldQueue: 0,
  };
  let seen = 0;
  let reposOk = 0;
  let maxSeenUpdatedAt: string | null = null;

  for (const repo of config.repos) {
    const listing = yield* Effect.result(
      client.listOpenIssues(repo, { since: config.since })
    );
    if (listing._tag === "Failure") {
      yield* fail(state, repo, `list failed (${listing.failure.message})`);
      continue;
    }
    const page = listing.success;

    if (page.notModified) {
      yield* Console.log(`[collector] ${repo}: not modified since cursor`);
      reposOk += 1;
      continue;
    }
    if (page.pages >= config.maxPages && page.issues.length > 0) {
      yield* Console.log(
        `[collector] ${repo}: pagination cap (${page.pages} pages) — cursor will not advance this tick`
      );
      state.capOrError = true;
    }

    const seenThisTick = new Set<number>();
    for (const issue of page.issues) {
      seen += 1;
      maxSeenUpdatedAt = latest(maxSeenUpdatedAt, issue.updatedAt);
      if (seenThisTick.has(issue.number)) {
        state.skipped.duplicate += 1;
        continue;
      }
      seenThisTick.add(issue.number);
      const preSkip = classifySkip(config, issue);
      if (preSkip !== null) {
        state.skipped[preSkip] += 1;
        continue;
      }
      yield* queueCandidate(config, client, repo, issue, state);
    }
    reposOk += 1;
  }

  // Advance only when every repo was listed completely, so a failed or capped
  // tick never skips work.
  const nextSince =
    state.errors.length === 0 && !state.capOrError
      ? (maxSeenUpdatedAt ?? config.since)
      : config.since;

  const summary = {
    errors: state.errors.length,
    nextSince,
    queued: state.queued,
    repos: config.repos.length,
    reposOk,
    rule: config.ruleVersion,
    seen,
    skipped: state.skipped,
    tick: "complete",
    wouldQueue: state.wouldQueue,
  };
  yield* Console.log(`[collector] summary ${JSON.stringify(summary)}`);
  return {
    errors: state.errors,
    nextSince,
    queued: state.queued,
    reposOk,
    seen,
    skipped: state.skipped,
    wouldQueue: state.wouldQueue,
  };
});

// Prefers a short-lived App installation token; falls back to GH_TOKEN.
export const createTokenProvider = Effect.fnUntraced(
  function* createTokenProvider(
    env: NodeJS.ProcessEnv
  ): Effect.fn.Return<
    { mode: "app" | "pat"; token: Effect.Effect<string, GitHubError> },
    ConfigError
  > {
    const appId = (env.GITHUB_APP_ID ?? "").trim();
    const installationId = (env.GITHUB_APP_INSTALLATION_ID ?? "").trim();
    const keyFile = (env.GITHUB_APP_PRIVATE_KEY_FILE ?? "").trim();
    const inlineKey = (env.GITHUB_APP_PRIVATE_KEY ?? "").trim();
    if (appId.length > 0 && installationId.length > 0) {
      if (keyFile.length === 0 && inlineKey.length === 0) {
        return yield* new ConfigError({
          message:
            "GITHUB_APP_ID/GITHUB_APP_INSTALLATION_ID set but no private key (set GITHUB_APP_PRIVATE_KEY_FILE)",
        });
      }
      const privateKey =
        keyFile.length > 0
          ? yield* Effect.try({
              catch: () =>
                new ConfigError({
                  message: "cannot read GITHUB_APP_PRIVATE_KEY_FILE",
                }),
              try: () => readFileSync(keyFile, "utf-8").trim(),
            })
          : inlineKey;
      const options: Parameters<typeof createTokenService>[1] = {};
      const apiBase = (env.GITHUB_API_BASE ?? "").trim();
      if (apiBase.length > 0) {
        options.apiBase = apiBase;
      }
      const service = yield* Effect.try({
        catch: () =>
          new ConfigError({ message: "invalid GitHub App credentials" }),
        try: () =>
          createTokenService({ appId, installationId, privateKey }, options),
      });
      yield* Console.log(
        "[collector] github access: App installation token (short-lived, scoped)"
      );
      return {
        mode: "app",
        token: Effect.tryPromise({
          catch: () =>
            githubError(
              "auth",
              "cannot obtain a GitHub App installation token"
            ),
          try: () => service.getToken(COLLECTOR_PERMISSIONS),
        }).pipe(Effect.map((minted) => minted.token)),
      };
    }
    const pat = (env.GH_TOKEN ?? env.GITHUB_TOKEN ?? "").trim();
    if (pat.length === 0) {
      return yield* new ConfigError({
        message:
          "no GitHub access configured: set GITHUB_APP_ID + GITHUB_APP_INSTALLATION_ID + GITHUB_APP_PRIVATE_KEY_FILE (preferred) or GH_TOKEN (transitional fallback)",
      });
    }
    yield* Console.log(
      "[collector] github access: static GH_TOKEN fallback (transitional; migrate to the GitHub App per docs/github-app.md)"
    );
    return { mode: "pat", token: Effect.succeed(pat) };
  }
);

const reportConfigError = (error: ConfigError) =>
  Console.error(`[collector] config: ${error.message}`).pipe(
    Effect.as(error.exitCode)
  );

export const runCollector = Effect.fnUntraced(
  function* runCollector(env: NodeJS.ProcessEnv) {
    const config = yield* configFromEnv(env);
    const { token } = yield* createTokenProvider(env);
    const client = yield* makeGitHubClient({
      apiBase: config.apiBase,
      maxPages: config.maxPages,
      maxRetries: config.maxRetries,
      token,
    });
    const result = yield* collectTick(config, client);
    return result.errors.length > 0 ? 1 : 0;
  },
  Effect.catchTag("ConfigError", reportConfigError)
);

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  NodeRuntime.runMain(
    runCollector(process.env).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      )
    )
  );
}

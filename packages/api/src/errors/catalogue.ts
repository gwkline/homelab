// The error catalogue (SP-28): every tagged error the UI can meet,
// mapped to a user-facing title, an explanation, and the next action
// a person can actually take. No raw error message reaches the UI —
// the message is diagnostic detail for logs, never the story the
// page tells. The catalogue is keyed by error tag; the guard test
// fails on any tagged error without an entry, so a new error cannot
// ship unmapped.
import { Schema } from "effect";

// One catalogue entry: what happened, in a person's words; what it
// means for what they were doing; what to do next.
export interface CatalogueEntry {
  readonly explanation: string;
  readonly nextAction: string;
  readonly title: string;
}

export const CatalogueEntryJson = Schema.Struct({
  explanation: Schema.String,
  nextAction: Schema.String,
  title: Schema.String,
});

// The tags the catalogue knows — the guard test keeps this union
// exactly what the boundary packages declare, both ways.
export type CatalogueTag =
  | "ActionError"
  | "AppConfigError"
  | "DevToolsError"
  | "FormatError"
  | "GitHubError"
  | "KubernetesError"
  | "MetricsError"
  | "PostgresError"
  | "ProcessError";

export const catalogue: Record<string, CatalogueEntry> &
  Record<CatalogueTag, CatalogueEntry> = {
  ActionError: {
    explanation:
      "The request to change something in the cluster was not accepted.",
    nextAction:
      "Try again in a moment; if it keeps failing, check the cluster's events for why.",
    title: "The change was refused",
  },
  AppConfigError: {
    explanation:
      "This console server is missing or has malformed configuration, so it cannot start correctly.",
    nextAction:
      "Check the server's configuration; every field it names must be set and valid.",
    title: "The server is misconfigured",
  },
  DevToolsError: {
    explanation: "A developer tool's health could not be read.",
    nextAction:
      "Check the tool's own status; the rest of the console is unaffected.",
    title: "A tool could not be read",
  },
  FormatError: {
    explanation: "A value the page wanted to display could not be formatted.",
    nextAction:
      "This is a bug in the console, not in your cluster — report it.",
    title: "A value could not be displayed",
  },
  GitHubError: {
    explanation:
      "The console could not talk to GitHub, or GitHub refused the request.",
    nextAction:
      "Check the GitHub token the server uses; a rate limit clears by itself in a while.",
    title: "GitHub could not be reached",
  },
  KubernetesError: {
    explanation:
      "The cluster's API server could not be reached, or refused the console's identity.",
    nextAction:
      "A refusal needs the service account's permissions fixed; a connection problem usually clears by itself.",
    title: "The cluster could not be reached",
  },
  MetricsError: {
    explanation: "Usage readings could not be fetched from VictoriaMetrics.",
    nextAction:
      "The rest of the page is still live; the usage columns stay blank until metrics answer.",
    title: "Metrics are unavailable",
  },
  PostgresError: {
    explanation:
      "The console's database could not be reached or refused the operation.",
    nextAction: "Check the database is up and the credentials are current.",
    title: "The database could not be reached",
  },
  ProcessError: {
    explanation: "A program the console needed to run failed.",
    nextAction: "Check the server logs for the command that failed and why.",
    title: "A tool failed to run",
  },
};

// The lookup the UI calls: a typed entry for a known tag, a typed
// absence for one the catalogue has not met — the guard test keeps
// the absence unreachable, so the UI never invents a story.
export const catalogueEntry = (tag: string): CatalogueEntry | null => {
  const entry = catalogue[tag];
  return entry === undefined ? null : entry;
};

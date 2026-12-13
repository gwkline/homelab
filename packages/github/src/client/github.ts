import type { Effect } from "effect";
import { Context, Schema } from "effect";

import type { GitHubError } from "./errors.ts";

// GitHub's REST verbs, kept to the set the client uses so an endpoint
// cannot smuggle in a typo.
export const GitHubMethod = Schema.Literals([
  "DELETE",
  "GET",
  "PATCH",
  "POST",
  "PUT",
]);
export type GitHubMethod = typeof GitHubMethod.Type;

// One request to the API. `path` is relative to the configured API base
// unless it is an absolute URL, which only a pagination link supplies.
// `etag` has three states: absent asks the live layer to use its cache,
// null forbids a conditional request, and a string sends that validator.
export interface GitHubRequest {
  readonly body?: unknown;
  readonly etag?: string | null;
  readonly method: GitHubMethod;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
}

export interface GitHubListRequest extends GitHubRequest {
  readonly maxPages?: number;
}

export interface GitHubResponse<A> {
  readonly body: A | null;
  readonly etag: string | null;
  readonly nextPageUrl: string | null;
  readonly notModified: boolean;
  readonly status: number;
}

export interface GitHubList<A> {
  readonly etag: string | null;
  readonly items: readonly A[];
  readonly notModified: boolean;
  readonly pages: number;
}

// The pagination safety cap shared by the live and fake layers: a
// listing must never walk an unbounded chain of Link headers.
export const DEFAULT_MAX_PAGES = 10;

// A schema the client can decode into and whose decoding needs no Effect
// services, so callers get a plain typed body back.
type BodySchema = Schema.Codec<unknown, unknown, never, never>;

// The GitHub boundary. `request` is one answer decoded as the endpoint's
// own schema; `requestVoid` is a write whose response body the caller
// does not read; `list` follows Link rel=next and aggregates the pages.
export interface GitHubClientService {
  readonly list: <S extends BodySchema>(
    request: GitHubListRequest,
    itemSchema: S
  ) => Effect.Effect<GitHubList<S["Type"]>, GitHubError>;
  readonly request: <S extends BodySchema>(
    request: GitHubRequest,
    schema: S
  ) => Effect.Effect<GitHubResponse<S["Type"]>, GitHubError>;
  readonly requestVoid: (
    request: GitHubRequest
  ) => Effect.Effect<GitHubResponse<null>, GitHubError>;
}

export class GitHub extends Context.Service<GitHub, GitHubClientService>()(
  "homelab/GitHub"
) {}

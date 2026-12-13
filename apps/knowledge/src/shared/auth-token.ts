import { createHash, timingSafeEqual } from "node:crypto";

import { Schema } from "effect";

// The roles the knowledge API admits. Admin may call every route; search may
// only search, and only when a search token has been configured.
export const AuthRoles = Schema.Literals(["admin", "search"]);
export type AuthRole = typeof AuthRoles.Type;

// One grammar for the bearer header: the scheme name, one or more spaces, and
// a non-empty token. Anything else is malformed rather than a credential.
const BEARER = /^Bearer\s+(?<token>.+)$/u;

export const parseBearerToken = (header: string): string | null =>
  BEARER.exec(header)?.groups?.["token"] ?? null;

const fingerprint = (token: string): Buffer =>
  createHash("sha256").update(token).digest();

// Both sides are hashed to a fixed width before comparison, so
// timingSafeEqual never sees different lengths and the comparison leaks
// neither length nor content.
export const tokenMatches = (presented: string, expected: string): boolean =>
  timingSafeEqual(fingerprint(presented), fingerprint(expected));

export const bearerTokenMatches = (
  header: string,
  expected: string
): boolean => {
  const token = parseBearerToken(header);
  return token === null ? false : tokenMatches(token, expected);
};

export interface AuthTokens {
  readonly admin: string;
  readonly search: string | null;
}

// Deny by default: the admin token is checked first, and the search token is
// only considered when one is configured. No match means no role.
export const roleForToken = (
  presented: string,
  tokens: AuthTokens
): AuthRole | null => {
  if (tokenMatches(presented, tokens.admin)) {
    return "admin";
  }
  if (tokens.search !== null && tokenMatches(presented, tokens.search)) {
    return "search";
  }
  return null;
};

export const roleForHeader = (
  header: string,
  tokens: AuthTokens
): AuthRole | null => {
  const token = parseBearerToken(header);
  return token === null ? null : roleForToken(token, tokens);
};

// The search token may only search; admin may use every endpoint. Both
// knowledge services apply the rule to the endpoint path they declared.
export const SEARCH_SCOPE_PATHS: ReadonlySet<string> = new Set(["/v1/search"]);

export const roleAllowsPath = (role: AuthRole, path: string): boolean =>
  role === "admin" || SEARCH_SCOPE_PATHS.has(path);

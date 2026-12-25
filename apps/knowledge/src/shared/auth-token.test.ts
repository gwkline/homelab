import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import type { AuthTokens } from "./auth-token.ts";
import {
  bearerTokenMatches,
  roleAllowsPath,
  roleForHeader,
  roleForToken,
} from "./auth-token.ts";

const tokens: AuthTokens = {
  admin: "admin-token",
  search: "search-token",
};

it("a bearer header matches only the exact expected token", () => {
  assert.equal(bearerTokenMatches("Bearer secret-token", "secret-token"), true);
  assert.equal(bearerTokenMatches("Bearer other-token", "secret-token"), false);
  assert.equal(bearerTokenMatches("secret-token", "secret-token"), false);
  assert.equal(bearerTokenMatches("Bearer ", "secret-token"), false);
  assert.equal(bearerTokenMatches("Basic secret-token", "secret-token"), false);
});

it("a very long token cannot leak its length through the comparison", () => {
  assert.equal(
    bearerTokenMatches(`Bearer ${"x".repeat(5000)}`, "secret-token"),
    false
  );
});

it("the configured admin and search tokens get their roles", () => {
  assert.equal(roleForHeader("Bearer admin-token", tokens), "admin");
  assert.equal(roleForHeader("Bearer search-token", tokens), "search");
  assert.equal(roleForHeader("Bearer unknown-token", tokens), null);
  assert.equal(roleForHeader("admin-token", tokens), null);
});

it("a search token is never a role when none is configured", () => {
  assert.equal(
    roleForToken("search-token", { admin: "admin-token", search: null }),
    null
  );
});

it("admin reaches every path while search reaches only search", () => {
  assert.equal(roleAllowsPath("admin", "/v1/ingest/version"), true);
  assert.equal(roleAllowsPath("admin", "/v1/search"), true);
  assert.equal(roleAllowsPath("search", "/v1/search"), true);
  assert.equal(roleAllowsPath("search", "/v1/ingest/version"), false);
});

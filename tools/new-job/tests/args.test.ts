import { Effect, Result } from "effect";
import { assert, it } from "vitest";

import { DEFAULT_REPO, decodeArgs } from "../src/args.ts";
import type { NewJobError } from "../src/errors.ts";

const decode = (argv: readonly string[]) => Effect.runSync(decodeArgs(argv));

const rejection = (argv: readonly string[]): NewJobError => {
  const result = Effect.runSync(Effect.result(decodeArgs(argv)));
  if (Result.isSuccess(result)) {
    assert.fail("expected the arguments to be refused");
  }
  return result.failure;
};

it("defaults to this repo, no print, and the two positionals", () => {
  assert.deepEqual(decode(["smoke-test", "echo hello"]), {
    command: "echo hello",
    name: "smoke-test",
    print: false,
    repo: DEFAULT_REPO,
  });
});

it("--print renders instead of applying", () => {
  assert.isTrue(decode(["--print", "smoke-test", "echo hello"]).print);
});

it("--repo replaces the clone repo", () => {
  const request = decode([
    "--repo",
    "gwkline/launchpad",
    "pr-check",
    "git log --oneline -5",
  ]);
  assert.equal(request.repo, "gwkline/launchpad");
  assert.equal(request.command, "git log --oneline -5");
});

it("a nested repo keeps every segment after the first slash", () => {
  const request = decode(["--repo", "acme/group/repo", "job", "true"]);
  assert.equal(request.repo, "acme/group/repo");
});

it("joins the remaining positionals into one command", () => {
  assert.equal(
    decode(["job", "npm", "ci", "&&", "npm", "test"]).command,
    "npm ci && npm test"
  );
});

it("treats tokens after the first positional as command text, not flags", () => {
  const request = decode(["job", "echo", "--print"]);
  assert.isFalse(request.print);
  assert.equal(request.command, "echo --print");
});

it("stops flag parsing at --", () => {
  const request = decode(["--print", "--", "job", "--repo", "x/y"]);
  assert.isTrue(request.print);
  assert.equal(request.name, "job");
  assert.equal(request.command, "--repo x/y");
});

it("refuses a missing command with the usage error", () => {
  const error = rejection(["only-a-name"]);
  assert.equal(error.kind, "usage");
  assert.include(error.message, "usage: new-job");
});

it("refuses an unknown flag", () => {
  assert.equal(rejection(["--force", "job", "true"]).kind, "usage");
});

it("refuses --repo without a value", () => {
  assert.equal(rejection(["--repo"]).kind, "usage");
});

it("refuses a repo without a slash", () => {
  assert.equal(rejection(["--repo", "gwkline", "job", "true"]).kind, "usage");
});

it("refuses a name that cannot be a Kubernetes Job name", () => {
  assert.equal(rejection(["Bad_Name", "true"]).kind, "usage");
});

it("refuses an empty command", () => {
  assert.equal(rejection(["job", ""]).kind, "usage");
});

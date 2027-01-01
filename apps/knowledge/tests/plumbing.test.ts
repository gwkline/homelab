import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { processError } from "@homelab/process/errors";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Process } from "@homelab/process/process";
import { Cause, Effect, Exit, Layer } from "effect";

import {
  GitPlumbing,
  GitPlumbingError,
  classifyGitRemoteFailure,
  gitEnvironment,
  gitTransport,
  normalizeRepositoryUrl,
  parseLsTreeOutput,
} from "../src/git/plumbing.ts";
import type { GitPlumbingErrorKind } from "../src/git/plumbing.ts";

// The plumbing is only as good as the argv it hands over, so the real
// process boundary here runs git with that argv rather than trusting a fake.
const makeSystemProcess = (): Layer.Layer<Process> =>
  Layer.succeed(Process)(
    Process.of({
      run: (spec) =>
        Effect.suspend(() => {
          const env: NodeJS.ProcessEnv = {
            ...process.env,
            ...spec.env,
            ...spec.secrets,
          };
          const options: SpawnSyncOptionsWithStringEncoding = {
            encoding: "utf-8",
            env,
            maxBuffer: spec.maxOutputBytes ?? 8 * 1024 * 1024,
            ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
            ...(spec.timeoutMs === undefined
              ? {}
              : { timeout: spec.timeoutMs }),
          };
          const child = spawnSync(spec.command, spec.args, options);
          if (child.error !== undefined) {
            return Effect.fail(
              processError("spawn", `cannot start ${spec.command}`)
            );
          }
          if (child.status === null) {
            return Effect.fail(
              processError("signal", `${spec.command} did not exit normally`)
            );
          }
          return Effect.succeed({
            command: spec.command,
            exitCode: child.status,
            stderr: child.stderr,
            stdout: child.stdout,
          });
        }),
    })
  );

const systemLayer = GitPlumbing.layer.pipe(Layer.provide(makeSystemProcess()));

const runWith = <A, E>(effect: Effect.Effect<A, E, GitPlumbing>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(systemLayer)));

const firstError = <A, E>(effect: Effect.Effect<A, E>): Promise<E> =>
  Effect.runPromise(Effect.flip(effect));

const failureKind = (
  exit: Exit.Exit<unknown, GitPlumbingError>
): GitPlumbingErrorKind | "success" | "other" => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  const error = Cause.squash(exit.cause);
  return error instanceof GitPlumbingError ? error.kind : "other";
};

const git = (cwd: string, args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const commitAll = (cwd: string, message: string): string => {
  git(cwd, ["add", "-A"]);
  git(cwd, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "-m",
    message,
  ]);
  return git(cwd, ["rev-parse", "HEAD"]).trim();
};

interface Fixture {
  readonly bare: string;
  readonly cleanup: () => Promise<void>;
  readonly repo: string;
  readonly root: string;
}

const createRepository = async (): Promise<Fixture> => {
  const root = await mkdtemp(path.join(tmpdir(), "git-plumbing-"));
  const repo = path.join(root, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "README.md"), "# fixture\n");
  await writeFile(path.join(repo, "src/app.ts"), "export const answer = 42;\n");
  commitAll(repo, "initial");
  return {
    bare: path.join(root, "bare.git"),
    cleanup: () => rm(root, { force: true, recursive: true }),
    repo,
    root,
  };
};

it("clone, ls-tree, cat-file and rev-parse read a bare copy", async ({
  onTestFinished,
}) => {
  const fixture = await createRepository();
  onTestFinished(fixture.cleanup);

  const seen = await runWith(
    Effect.gen(function* readRepository() {
      const plumbing = yield* GitPlumbing;
      const cloned = yield* plumbing.clone({
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
      });
      assert.equal(cloned.exitCode, 0);

      const commit = yield* plumbing.revParseCommit({
        candidate: "main",
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
      });
      assert.ok(commit, "the cloned bare copy has a main commit");

      const entries = yield* plumbing.lsTree({
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
        treeish: commit,
      });
      assert.deepEqual(entries.map((entry) => entry.path).toSorted(), [
        "README.md",
        "src/app.ts",
      ]);

      const readme = entries.find((entry) => entry.path === "README.md");
      assert.ok(readme, "README.md is in the tree");
      const blob = yield* plumbing.catFile({
        directory: fixture.bare,
        object: readme.blobHash,
        repositoryUrl: fixture.repo,
      });
      assert.equal(blob.exitCode, 0);
      assert.equal(blob.stdout, "# fixture\n");
      assert.equal(readme.size, blob.stdout.length);
      return commit;
    })
  );

  assert.match(seen, /^[0-9a-f]{40}$/u);
});

it("fetch advances a bare copy and diff reports the change", async ({
  onTestFinished,
}) => {
  const fixture = await createRepository();
  onTestFinished(fixture.cleanup);

  await runWith(
    Effect.gen(function* cloneOnce() {
      const plumbing = yield* GitPlumbing;
      yield* plumbing.clone({
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
      });
    })
  );

  const first = git(fixture.repo, ["rev-parse", "HEAD"]).trim();
  await writeFile(path.join(fixture.repo, "NOTES.md"), "new notes\n");
  const second = commitAll(fixture.repo, "add notes");
  assert.notEqual(first, second);

  const outcome = await runWith(
    Effect.gen(function* advance() {
      const plumbing = yield* GitPlumbing;
      const before = yield* plumbing.revParseCommit({
        candidate: "main",
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
      });
      yield* plumbing.fetch({
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
      });
      const after = yield* plumbing.revParseCommit({
        candidate: "refs/remotes/origin/main",
        directory: fixture.bare,
        repositoryUrl: fixture.repo,
      });
      assert.ok(before !== null && after !== null);
      const changed = yield* plumbing.diff({
        directory: fixture.bare,
        from: before,
        nameOnly: true,
        repositoryUrl: fixture.repo,
        to: after,
      });
      const unchanged = yield* plumbing.diff({
        directory: fixture.bare,
        from: before,
        nameOnly: true,
        repositoryUrl: fixture.repo,
        to: before,
      });
      return { after, before, changed, unchanged };
    })
  );

  assert.equal(outcome.before, first);
  assert.equal(outcome.after, second);
  assert.equal(outcome.changed.exitCode, 1);
  assert.match(outcome.changed.stdout, /NOTES\.md/u);
  assert.equal(outcome.unchanged.exitCode, 0);
  assert.equal(outcome.unchanged.stdout, "");
});

it("a token travels as an env-scoped secret header, never in argv", async () => {
  const script = makeProcessScript();
  script.results.push(
    { command: "git", exitCode: 0, stderr: "", stdout: "" },
    { command: "git", exitCode: 0, stderr: "", stdout: "" }
  );
  const layer = GitPlumbing.layer.pipe(Layer.provide(makeProcessFake(script)));
  const token = "ghp_plumbing-token-123456";

  await Effect.runPromise(
    Effect.gen(function* cloneBoth() {
      const plumbing = yield* GitPlumbing;
      yield* plumbing.clone({
        directory: "/tmp/copy-remote",
        repositoryUrl: "https://github.com/gwkline/homelab",
        token,
      });
      yield* plumbing.clone({
        directory: "/tmp/copy-local",
        repositoryUrl: "/srv/repos/notes",
      });
    }).pipe(Effect.provide(layer))
  );

  assert.equal(script.calls.length, 2);
  const [remote, local] = script.calls;
  assert.ok(remote);
  assert.deepEqual(remote.args, [
    "clone",
    "--bare",
    "--filter=blob:none",
    "--",
    "https://github.com/gwkline/homelab",
    "/tmp/copy-remote",
  ]);
  assert.equal(remote.env?.GIT_ALLOW_PROTOCOL, "https");
  assert.equal(remote.env?.GIT_TERMINAL_PROMPT, "0");
  assert.equal(
    remote.env?.GIT_CONFIG_KEY_0,
    "http.https://github.com/.extraheader"
  );
  assert.equal(remote.env?.GIT_CONFIG_VALUE_0, undefined);
  assert.match(
    remote.secrets?.GIT_CONFIG_VALUE_0 ?? "",
    /^Authorization: Basic /u
  );
  assert.equal(remote.secrets?.GIT_CONFIG_VALUE_0?.includes(token), false);
  assert.equal(JSON.stringify(remote.args).includes(token), false);
  assert.equal(JSON.stringify(remote.env).includes(token), false);

  assert.ok(local);
  assert.deepEqual(local.args, [
    "clone",
    "--bare",
    "--",
    "/srv/repos/notes",
    "/tmp/copy-local",
  ]);
  assert.equal(local.env?.GIT_ALLOW_PROTOCOL, "file");
  assert.equal(local.secrets, undefined);
});

it("git may only use the repository's own transport", async ({
  onTestFinished,
}) => {
  const fixture = await createRepository();
  onTestFinished(fixture.cleanup);

  const transports = await Effect.runPromise(
    Effect.gen(function* transportsOf() {
      return {
        https: yield* gitTransport("https://github.com/gwkline/homelab"),
        scp: yield* gitTransport("git@github.com:gwkline/homelab.git"),
        local: yield* gitTransport("/srv/repos/notes"),
        file: yield* gitTransport("file:///srv/repos/notes"),
      };
    })
  );
  assert.equal(transports.https, "https");
  assert.equal(transports.scp, "ssh");
  assert.equal(transports.local, "file");
  assert.equal(transports.file, "file");

  const env = {
    ...process.env,
    ...gitEnvironment("https").env,
  };
  const child = spawnSync(
    "git",
    ["clone", "--bare", fixture.repo, path.join(fixture.root, "copy")],
    { encoding: "utf-8", env }
  );
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /transport 'file' not allowed/u);
});

it("normalized URLs cover scp syntax and reject credentials", async () => {
  const normalized = await Effect.runPromise(
    Effect.gen(function* normalizeAll() {
      return {
        scp: yield* normalizeRepositoryUrl(
          "git@github.com:gwkline/homelab.git"
        ),
        https: yield* normalizeRepositoryUrl(
          "https://github.com/gwkline/homelab"
        ),
        local: yield* normalizeRepositoryUrl("/srv/repos/notes"),
      };
    })
  );
  assert.equal(normalized.scp, "ssh://git@github.com/gwkline/homelab.git");
  assert.equal(normalized.https, "https://github.com/gwkline/homelab");
  assert.equal(normalized.local, "/srv/repos/notes");

  const password = await firstError(
    normalizeRepositoryUrl("https://user:secret@github.com/x/y")
  );
  assert.equal(password.kind, "config");
  assert.equal(password.message.includes("secret"), false);
  const username = await firstError(
    normalizeRepositoryUrl("https://token@github.com/x/y")
  );
  assert.equal(username.kind, "config");
  const protocol = await firstError(
    normalizeRepositoryUrl("ftp://example.com/x")
  );
  assert.equal(protocol.kind, "transport");
  const garbage = await firstError(normalizeRepositoryUrl("not a url"));
  assert.equal(garbage.kind, "config");
});

it("invalid options are refused before git runs", async () => {
  const script = makeProcessScript();
  const layer = GitPlumbing.layer.pipe(Layer.provide(makeProcessFake(script)));

  const kinds = await Effect.runPromise(
    Effect.gen(function* rejectAll() {
      const plumbing = yield* GitPlumbing;
      const base = {
        directory: "/tmp/repo",
        repositoryUrl: "/srv/repos/notes",
      };
      return [
        failureKind(
          yield* Effect.exit(plumbing.fetch({ ...base, refspecs: ["-x"] }))
        ),
        failureKind(
          yield* Effect.exit(plumbing.fetch({ ...base, remote: "bad remote" }))
        ),
        failureKind(
          yield* Effect.exit(plumbing.catFile({ ...base, object: "-rf" }))
        ),
        failureKind(
          yield* Effect.exit(plumbing.revParse({ ...base, candidate: "a b" }))
        ),
        failureKind(
          yield* Effect.exit(plumbing.clone({ ...base, directory: "-x" }))
        ),
      ];
    }).pipe(Effect.provide(layer))
  );

  assert.deepEqual(kinds, ["decode", "decode", "decode", "decode", "decode"]);
  assert.equal(script.calls.length, 0);
});

it("a failing clone is a typed error and never leaks the token", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "git-plumbing-fail-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const missing = path.join(root, "missing-repo");
  const token = "ghp_clone-failure-token-12345";

  const error = await runWith(
    Effect.gen(function* failClone() {
      const plumbing = yield* GitPlumbing;
      return yield* plumbing.clone({
        directory: path.join(root, "copy"),
        repositoryUrl: missing,
        token,
      });
    }).pipe(Effect.flip)
  );

  assert.equal(error.kind, "process");
  assert.equal(error.processKind, "exit");
  assert.equal(error.message.includes(token), false);
});

it("classifies remote git failures without echoing the token", () => {
  const token = "ghp_clone-failure-token-12345";
  assert.equal(
    classifyGitRemoteFailure(
      `remote: Invalid username or token.\nfatal: Authentication failed for 'https://github.com/gwkline/homelab/'\n${token}`,
      token
    ),
    "authentication failed"
  );
  assert.equal(
    classifyGitRemoteFailure(
      "fatal: repository 'https://github.com/gwkline/launchpad/' not found"
    ),
    "repository not found"
  );
  assert.equal(
    classifyGitRemoteFailure(
      "fatal: unable to access: Could not resolve host: github.com"
    ),
    "DNS lookup failed"
  );
  assert.equal(
    classifyGitRemoteFailure(
      "fatal: unable to access: Failed to connect to github.com port 443"
    ),
    "network failed"
  );
});

it("ls-tree parsing skips non-blobs and rejects malformed records", async () => {
  const blobSha = "a".repeat(40);
  const commitSha = "b".repeat(40);
  const records = [
    `100644 blob ${blobSha}     12\tfile.txt`,
    `120000 blob ${blobSha}      3\tlink`,
    `160000 commit ${commitSha}      0\tsub`,
  ];

  const entries = await Effect.runPromise(
    parseLsTreeOutput(`${records.join("\0")}\0`)
  );
  assert.deepEqual(entries, [
    { blobHash: blobSha, path: "file.txt", size: 12 },
  ]);

  const malformed = await firstError(
    parseLsTreeOutput("100644 blob deadbeef 1\tfile")
  );
  assert.equal(malformed.kind, "answer");
  const noPath = await firstError(
    parseLsTreeOutput(`100644 blob ${blobSha} 1`)
  );
  assert.equal(noPath.kind, "answer");
  const badSize = await firstError(
    parseLsTreeOutput(`100644 blob ${blobSha}     nope\tsize`)
  );
  assert.equal(badSize.kind, "answer");
});

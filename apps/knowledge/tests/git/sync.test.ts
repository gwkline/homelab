import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { parseLsTreeOutput } from "../../src/git/plumbing.ts";
import {
  assessBlob,
  canonicalSourceUrl,
  classifyContent,
  createInMemoryGitSourceStore,
  DEFAULT_EXCLUDE_PATTERNS,
  deriveSourceKey,
  documentIdFor,
  filterGitTree,
  gitSourceError,
  isBinaryExtension,
  isDefaultExcluded,
  looksSecretNamed,
  matchGitPath,
  planGitSource,
  resolveGitSourceConfig,
  sha256Hex,
  sniffBinary,
  SYNC_READ_CONCURRENCY,
  syncGitSource,
} from "../../src/git/sync.ts";
import type {
  GitManifestEntry,
  GitRepository,
  GitSourceConfig,
  GitSourceError,
  GitSyncOp,
} from "../../src/git/sync.ts";

const NAMESPACE = "git-source-test";

const git = (repoDir: string, args: string[]): Buffer =>
  execFileSync("git", args, {
    cwd: repoDir,
    encoding: "buffer",
    stdio: ["ignore", "pipe", "ignore"],
  });

const gitText = (repoDir: string, args: string[]): string =>
  git(repoDir, args).toString("utf-8");

const commitAll = (repoDir: string, message: string): string => {
  git(repoDir, ["add", "-A"]);
  git(repoDir, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "-m",
    message,
  ]);
  return gitText(repoDir, ["rev-parse", "HEAD"]).trim();
};

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
]);

const writeFixtureFile = async (
  repoDir: string,
  relativePath: string,
  content: string | Uint8Array
): Promise<void> => {
  const target = path.join(repoDir, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
};

const createFixtureRepository = async (): Promise<{
  cleanup: () => Promise<void>;
  repoDir: string;
  root: string;
}> => {
  const root = await mkdtemp(path.join(tmpdir(), "git-source-test-"));
  const repoDir = path.join(root, "repo");
  await mkdir(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  await writeFixtureFile(
    repoDir,
    "README.md",
    "# Fixture repo\n\nUsed by the git-source tests.\n"
  );
  await writeFixtureFile(repoDir, "notes.txt", "scratch notes\n");
  await writeFixtureFile(repoDir, "empty.txt", "");
  await writeFixtureFile(
    repoDir,
    "src/app.ts",
    'export const main = (): string => "hello";\n'
  );
  await writeFixtureFile(repoDir, "src/lib.ts", "export const answer = 42;\n");
  await writeFixtureFile(
    repoDir,
    "package-lock.json",
    '{"lockfileVersion": 3}\n'
  );
  await writeFixtureFile(repoDir, ".env", "API_TOKEN=supersecret\n");
  await writeFixtureFile(repoDir, "assets/logo.png", PNG_BYTES);
  await writeFixtureFile(repoDir, "vendor/dep.js", "const dep = 1;\n");
  await writeFixtureFile(repoDir, "secrets/key.txt", "k\n");
  commitAll(repoDir, "initial");
  return {
    cleanup: () => rm(root, { force: true, recursive: true }),
    repoDir,
    root,
  };
};

// Reads the fixture through git in the test, standing in for the repository
// port that the ingest entrypoint supplies in production.
const makeRepository = (repoDir: string): GitRepository => ({
  findBlob: () => Effect.succeed(null),
  listBlobs: (commitSha) =>
    Effect.try({
      catch: () => gitSourceError("repository", "git ls-tree failed"),
      try: () => gitText(repoDir, ["ls-tree", "-r", "--long", "-z", commitSha]),
    }).pipe(
      Effect.flatMap((output) =>
        parseLsTreeOutput(output).pipe(
          Effect.mapError(() =>
            gitSourceError("repository", "git ls-tree did not decode")
          )
        )
      )
    ),
  readBlob: (blobHash) =>
    Effect.try({
      catch: () => gitSourceError("repository", "git cat-file failed"),
      try: () => new Uint8Array(git(repoDir, ["cat-file", "blob", blobHash])),
    }),
  resolveCommit: (ref) =>
    Effect.try({
      catch: () => gitSourceError("repository", "git rev-parse failed"),
      try: () =>
        gitText(repoDir, [
          "rev-parse",
          "--verify",
          "--end-of-options",
          `${ref}^{commit}`,
        ]).trim(),
    }),
});

const sourceConfig = (
  repoDir: string,
  overrides: Partial<GitSourceConfig> = {}
): GitSourceConfig => ({
  cacheDir: path.join(repoDir, "..", "cache"),
  namespace: NAMESPACE,
  ref: "main",
  repositoryUrl: repoDir,
  ...overrides,
});

const manifestEntry = (
  filePath: string,
  blobHash: string,
  version = 1
): GitManifestEntry => ({
  blobHash,
  contentHash: `hash-${filePath}`,
  documentId: documentIdFor(NAMESPACE, filePath),
  firstCommitSha: "a".repeat(40),
  path: filePath,
  version,
});

const configFailure = (config: GitSourceConfig): Promise<GitSourceError> =>
  Effect.runPromise(Effect.flip(resolveGitSourceConfig(config)));

const matches = (pattern: string, filePath: string): Promise<boolean> =>
  Effect.runPromise(matchGitPath(pattern, filePath));

it("config validation: urls, refs, namespace, patterns, token", async () => {
  const resolved = await Effect.runPromise(
    resolveGitSourceConfig({
      namespace: "docs",
      ref: "main",
      repositoryUrl: "git@github.com:owner/repo.git",
    })
  );
  assert.equal(resolved.repositoryUrl, "ssh://git@github.com/owner/repo.git");

  const badUrl = await configFailure({
    namespace: "n",
    ref: "main",
    repositoryUrl: "not a url",
  });
  assert.equal(badUrl.kind, "config");
  assert.match(badUrl.message, /repositoryUrl/u);

  for (const ref of ["-c", "a..b", "HEAD@{0}", "x.lock"]) {
    const error = await configFailure({
      namespace: "n",
      ref,
      repositoryUrl: "/tmp/x",
    });
    assert.equal(error.kind, "config", ref);
    assert.match(error.message, /invalid git ref/u, ref);
  }

  const badNamespace = await configFailure({
    namespace: "bad namespace!",
    ref: "main",
    repositoryUrl: "/tmp/x",
  });
  assert.match(badNamespace.message, /invalid namespace/u);

  const emptyInclude = await configFailure({
    include: [],
    namespace: "n",
    ref: "main",
    repositoryUrl: "/tmp/x",
  });
  assert.match(emptyInclude.message, /include/u);

  const badExclude = await configFailure({
    exclude: ["ok", ""],
    namespace: "n",
    ref: "main",
    repositoryUrl: "/tmp/x",
  });
  assert.match(badExclude.message, /exclude/u);

  const badSize = await configFailure({
    maxBlobBytes: 0,
    namespace: "n",
    ref: "main",
    repositoryUrl: "/tmp/x",
  });
  assert.match(badSize.message, /maxBlobBytes/u);

  for (const token of ["short", "has space"]) {
    const error = await configFailure({
      namespace: "n",
      ref: "main",
      repositoryUrl: "/tmp/x",
      token,
    });
    assert.match(error.message, /token/u, token);
  }
});

it("document ids are deterministic, UUID-shaped, and path-scoped", () => {
  const first = documentIdFor("ns", "README.md");
  const again = documentIdFor("ns", "README.md");
  const other = documentIdFor("ns", "docs/README.md");
  assert.equal(first, again);
  assert.notEqual(first, other);
  assert.match(
    first,
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  );
});

it("source keys separate namespace, repository, and ref", () => {
  const base = { namespace: "n", ref: "main", repositoryUrl: "/tmp/r" };
  assert.equal(deriveSourceKey(base), deriveSourceKey({ ...base }));
  assert.notEqual(
    deriveSourceKey(base),
    deriveSourceKey({ ...base, ref: "dev" })
  );
});

it("glob matching covers **, dir subtrees, bare names, and anchoring", async () => {
  assert.equal(await matches("**", "any/where.md"), true);
  assert.equal(await matches("*.md", "docs/a.md"), true);
  assert.equal(await matches("*.md", "docs/a.txt"), false);
  assert.equal(await matches("src/**", "src/a/b.ts"), true);
  assert.equal(await matches("src/**", "other/x.ts"), false);
  assert.equal(await matches("docs/", "docs/x.md"), true);
  assert.equal(await matches("docs/", "other/x.md"), false);
  assert.equal(await matches("**/*.ts", "a.ts"), true);
  assert.equal(await matches("**/*.ts", "x/y.ts"), true);
  assert.equal(await matches("/README.md", "README.md"), true);
  assert.equal(await matches("/README.md", "docs/README.md"), false);
  assert.equal(await matches("vendor", "vendor/x.js"), true);
  assert.equal(await matches("vendor", "src/vendor/y.js"), true);
  assert.equal(await matches("vendor", "src/myvendor.js"), false);
  assert.equal(await matches("a/**/b.ts", "a/b.ts"), true);
  assert.equal(await matches("a/**/b.ts", "a/x/y/b.ts"), true);
  assert.equal(await matches("?.ts", "a.ts"), true);
  assert.equal(await matches("?.ts", "ab.ts"), false);
  assert.equal(await matches(".env.*", ".env.local"), true);

  const error = await Effect.runPromise(Effect.flip(matchGitPath("", "x")));
  assert.equal(error.kind, "pattern");
});

it("defaults exclude vendored, generated, lockfiles, binaries, and secrets", () => {
  // Binary payloads are excluded later, at assessment time.
  for (const excluded of [
    "package-lock.json",
    "bun.lock",
    "yarn.lock",
    "Cargo.lock",
    "node_modules/x.js",
    "vendor/y.go",
    "third_party/z.cc",
    "dist/bundle.js",
    "gen/proto/api.pb.go",
    "src/types.d.ts",
    "app.min.js",
    ".env",
    ".env.local",
    "server.pem",
    "host.key",
    "id_rsa",
    "secrets/key.txt",
    "credentials.json",
  ]) {
    assert.equal(isDefaultExcluded(excluded), true, excluded);
  }
  assert.equal(isBinaryExtension("logo.png"), true);
  assert.equal(isBinaryExtension("archive.zip"), true);
  for (const kept of [
    "README.md",
    "src/app.ts",
    "docs/guide.md",
    "assets/diagram.svg",
    "requirements.txt",
    "infra/main.tf",
  ]) {
    assert.equal(isDefaultExcluded(kept), false, kept);
  }
  assert.ok(DEFAULT_EXCLUDE_PATTERNS.includes("node_modules"));
});

it("secret-name detection applies in every mode", () => {
  assert.equal(looksSecretNamed(".env"), true);
  assert.equal(looksSecretNamed("config/.env.production"), true);
  assert.equal(looksSecretNamed("secrets/api.txt"), true);
  assert.equal(looksSecretNamed("src/app.ts"), false);
});

it("binary detection: extensions, NUL bytes, and mojibake ratio", () => {
  assert.equal(isBinaryExtension("logo.png"), true);
  assert.equal(isBinaryExtension("notes.txt"), false);
  assert.equal(sniffBinary(PNG_BYTES), true);
  assert.equal(sniffBinary(Uint8Array.from([0x61, 0x62, 0x63])), false);
  const latin1 = Uint8Array.from([0x61, 0xe9, 0xff, 0xe9, 0xff, 0xe9, 0xff]);
  assert.equal(sniffBinary(latin1), true);
});

it("blob assessment gates: empty, too-large, secret, binary, text", () => {
  assert.deepEqual(assessBlob("empty.txt", Uint8Array.of(), 1000), {
    kind: "empty",
  });
  assert.deepEqual(assessBlob("big.txt", Uint8Array.from([1, 2, 3, 4]), 3), {
    kind: "too-large",
  });
  assert.deepEqual(assessBlob(".env", Uint8Array.from([0x41]), 1000), {
    kind: "secret",
  });
  assert.deepEqual(assessBlob("blob.bin", PNG_BYTES, 1000), {
    kind: "binary",
  });
  const pem =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n";
  assert.deepEqual(
    assessBlob("id_file", Uint8Array.from(Buffer.from(pem, "utf-8")), 1000),
    { kind: "secret" }
  );
  const text = assessBlob(
    "src/app.ts",
    Uint8Array.from(Buffer.from("export {};\n", "utf-8")),
    1000
  );
  assert.equal(text.kind, "text");
  assert.ok(text.kind === "text");
  assert.equal(text.contentHash, sha256Hex("export {};\n"));
  assert.equal(
    text.contentHash,
    createHash("sha256").update("export {};\n", "utf-8").digest("hex")
  );
});

it("content classification separates markdown, code, and plain text", () => {
  assert.deepEqual(classifyContent("README.md"), {
    contentKind: "markdown",
    language: "markdown",
  });
  assert.deepEqual(classifyContent("src/app.ts"), {
    contentKind: "code",
    language: "ts",
  });
  assert.deepEqual(classifyContent("Dockerfile"), {
    contentKind: "code",
    language: "dockerfile",
  });
  assert.deepEqual(classifyContent("notes.txt"), {
    contentKind: "text",
    language: null,
  });
});

it("canonical URLs are commit-pinned per forge and file:// for local", async () => {
  const sha = "a".repeat(40);
  const url = (repositoryUrl: string, filePath: string): Promise<string> =>
    Effect.runPromise(canonicalSourceUrl(repositoryUrl, sha, filePath));

  assert.equal(
    await url("https://github.com/owner/repo.git", "a/b.md"),
    `https://github.com/owner/repo/blob/${sha}/a/b.md`
  );
  assert.equal(
    await url("https://gitlab.com/owner/repo", "a.md"),
    `https://gitlab.com/owner/repo/-/blob/${sha}/a.md`
  );
  assert.equal(
    await url("https://bitbucket.org/owner/repo", "a.md"),
    `https://bitbucket.org/owner/repo/src/${sha}/a.md`
  );
  assert.equal(
    await url("git@github.com:owner/repo.git", "a.md"),
    `https://github.com/owner/repo/blob/${sha}/a.md`
  );
  assert.equal(
    await url("/tmp/repo", "a.md"),
    pathToFileURL(path.join("/tmp/repo", "a.md")).href
  );
});

it("tree filtering: include, exclude, and default exclusions compose", async () => {
  const resolved = await Effect.runPromise(
    resolveGitSourceConfig({
      exclude: ["src/legacy/**"],
      include: ["**"],
      namespace: "n",
      ref: "main",
      repositoryUrl: "/tmp/r",
    })
  );
  const tree = [
    { blobHash: "1".repeat(40), path: "README.md", size: 10 },
    { blobHash: "2".repeat(40), path: "src/app.ts", size: 10 },
    { blobHash: "3".repeat(40), path: "src/legacy/old.ts", size: 10 },
    { blobHash: "4".repeat(40), path: "vendor/dep.js", size: 10 },
  ];
  const filtered = filterGitTree(tree, resolved);
  assert.deepEqual(
    filtered.entries.map((entry) => entry.path),
    ["README.md", "src/app.ts"]
  );
  assert.equal(filtered.excluded, 2);
});

it("plan diffs add/change/delete/rename and skips unchanged blobs", async () => {
  const manifest = {
    commitSha: "a".repeat(40),
    entries: {
      "kept.ts": manifestEntry("kept.ts", "b".repeat(40)),
      "old.txt": manifestEntry("old.txt", "c".repeat(40)),
      "same.ts": manifestEntry("same.ts", "d".repeat(40)),
    },
    sourceKey: "k",
  };
  const tree = [
    { blobHash: "9".repeat(40), path: "kept.ts", size: 1 },
    { blobHash: "e".repeat(40), path: "changed.ts", size: 1 },
    { blobHash: "c".repeat(40), path: "moved.ts", size: 1 },
    { blobHash: "d".repeat(40), path: "same.ts", size: 1 },
    { blobHash: "f".repeat(40), path: "new.ts", size: 1 },
  ];
  const runPlan = (): Promise<readonly GitSyncOp[]> =>
    Effect.runPromise(planGitSource(manifest, tree, NAMESPACE));
  const ops = await runPlan();
  const byKind = new Map(ops.map((op) => [op.kind, op]));
  assert.ok(byKind.has("unchanged"));
  assert.ok(byKind.has("added"));
  assert.ok(byKind.has("modified"));
  assert.ok(byKind.has("renamed"));
  // The deleted old.txt blob reappearing at moved.ts is the rename; no
  // plain deletion remains.
  assert.equal(
    ops.some((op) => op.kind === "deleted"),
    false
  );
  const renamed = byKind.get("renamed");
  assert.ok(renamed);
  assert.equal(renamed.kind, "renamed");
  if (renamed.kind === "renamed") {
    assert.equal(renamed.fromPath, "old.txt");
    assert.equal(renamed.toPath, "moved.ts");
    assert.equal(renamed.documentId, documentIdFor(NAMESPACE, "moved.ts"));
  }
  assert.deepEqual(await runPlan(), ops);
});

it("plan keeps copies as separate adds (same blob, both paths live)", async () => {
  const ops = await Effect.runPromise(
    planGitSource(
      { commitSha: null, entries: {}, sourceKey: "k" },
      [
        { blobHash: "f".repeat(40), path: "a.txt", size: 1 },
        { blobHash: "f".repeat(40), path: "b.txt", size: 1 },
      ],
      NAMESPACE
    )
  );
  assert.equal(
    ops.every((op) => op.kind === "added"),
    true
  );
  assert.equal(ops.length, 2);
  assert.notEqual(ops[0]?.documentId, ops[1]?.documentId);
});

it("fixture repo: first sync ingests selected files with full provenance", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const repository = makeRepository(fixture.repoDir);
  const report = await Effect.runPromise(
    syncGitSource(repository, store, sourceConfig(fixture.repoDir))
  );

  assert.equal(report.added, 4);
  assert.equal(report.deleted, 0);
  assert.equal(report.modified, 0);
  assert.equal(report.renamed, 0);
  assert.equal(report.unchanged, 0);
  assert.equal(report.skippedBinary, 1);
  assert.equal(report.skippedEmpty, 1);
  assert.equal(report.scanned, 6);
  assert.equal(report.excluded, 4);
  assert.equal(store.documents.size, 4);

  const commit = gitText(fixture.repoDir, ["rev-parse", "HEAD"]).trim();
  assert.equal(report.commitSha, commit);
  const readme = store.documents.get(documentIdFor(NAMESPACE, "README.md"));
  assert.ok(readme);
  assert.equal(readme.source, "git");
  assert.equal(readme.namespace, NAMESPACE);
  assert.equal(readme.externalId, "README.md");
  assert.equal(readme.path, "README.md");
  assert.equal(readme.title, "Fixture repo");
  assert.equal(readme.repositoryUrl, fixture.repoDir);
  assert.equal(readme.ref, "main");
  assert.equal(readme.commitSha, commit);
  assert.equal(
    readme.blobHash,
    gitText(fixture.repoDir, ["rev-parse", "HEAD:README.md"]).trim()
  );
  assert.equal(readme.contentHash, sha256Hex(readme.text));
  assert.equal(
    readme.url,
    pathToFileURL(path.join(fixture.repoDir, "README.md")).href
  );
  assert.equal(readme.contentKind, "markdown");
  assert.equal(readme.lineRange.start, 1);
  assert.equal(readme.lineRange.end, 3);
  assert.equal(readme.version, 1);
  assert.equal(readme.firstCommitSha, commit);
  assert.equal(readme.renamedFrom, null);

  const app = store.documents.get(documentIdFor(NAMESPACE, "src/app.ts"));
  assert.ok(app);
  assert.equal(app.contentKind, "code");
  assert.equal(app.language, "ts");
  assert.equal(app.lineRange.end, 1);

  const manifest = store.manifests.get(report.sourceKey);
  assert.ok(manifest);
  assert.equal(manifest.commitSha, commit);
  assert.deepEqual(Object.keys(manifest.entries).toSorted(), [
    "README.md",
    "notes.txt",
    "src/app.ts",
    "src/lib.ts",
  ]);
  assert.equal(
    report.ops.every((op) => op.kind === "added"),
    true
  );
});

it("resync with no changes skips every blob and rewrites nothing", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const repository = makeRepository(fixture.repoDir);
  const config = sourceConfig(fixture.repoDir);
  const first = await Effect.runPromise(
    syncGitSource(repository, store, config)
  );
  const readmeBefore = store.documents.get(
    documentIdFor(NAMESPACE, "README.md")
  );
  assert.ok(readmeBefore);

  const second = await Effect.runPromise(
    syncGitSource(repository, store, config)
  );
  assert.equal(second.unchanged, 4);
  // Skipped blobs (empty, binary) are never manifest-tracked, so they
  // re-appear as skipped adds on every sync instead of counting as
  // unchanged.
  assert.equal(second.added, 0);
  assert.equal(second.skippedEmpty, 1);
  assert.equal(second.skippedBinary, 1);
  assert.equal(second.ops.length, 2);
  assert.equal(second.commitSha, first.commitSha);
  assert.equal(
    store.documents.get(documentIdFor(NAMESPACE, "README.md")),
    readmeBefore
  );
  assert.equal(store.tombstones.length, 0);
});

it("fixture repo: add/change/delete/rename across syncs", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const config = sourceConfig(fixture.repoDir);
  await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );
  const firstCommit = gitText(fixture.repoDir, ["rev-parse", "HEAD"]).trim();
  const originalApp = store.documents.get(
    documentIdFor(NAMESPACE, "src/app.ts")
  );
  assert.ok(originalApp);
  const movedBlob = gitText(fixture.repoDir, [
    "rev-parse",
    "HEAD:src/lib.ts",
  ]).trim();
  const notesBlob = gitText(fixture.repoDir, [
    "rev-parse",
    "HEAD:notes.txt",
  ]).trim();

  await writeFixtureFile(
    fixture.repoDir,
    "src/app.ts",
    'export const main = (): string => "hello v2";\n'
  );
  await writeFixtureFile(
    fixture.repoDir,
    "NEW.md",
    "# Fresh\nno trailing newline"
  );
  git(fixture.repoDir, ["rm", "-q", "notes.txt"]);
  git(fixture.repoDir, ["mv", "src/lib.ts", "src/renamed-lib.ts"]);
  const secondCommit = commitAll(fixture.repoDir, "add/change/delete/rename");

  const report = await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );
  assert.equal(report.added, 1);
  assert.equal(report.modified, 1);
  assert.equal(report.renamed, 1);
  assert.equal(report.deleted, 1);
  assert.equal(report.unchanged, 1);
  assert.equal(report.skippedEmpty, 1);
  assert.equal(report.commitSha, secondCommit);

  // Modified file: same document identity, new version, recorded lineage.
  const updatedApp = store.documents.get(
    documentIdFor(NAMESPACE, "src/app.ts")
  );
  assert.ok(updatedApp);
  assert.equal(updatedApp.documentId, originalApp.documentId);
  assert.equal(updatedApp.version, 2);
  assert.equal(updatedApp.commitSha, secondCommit);
  assert.equal(updatedApp.firstCommitSha, firstCommit);
  assert.equal(updatedApp.previousBlobHash, originalApp.blobHash);
  assert.equal(updatedApp.previousContentHash, originalApp.contentHash);
  assert.notEqual(updatedApp.contentHash, originalApp.contentHash);
  assert.equal(updatedApp.text.includes("v2"), true);

  // Renamed file: stale path gone, provenance links old to new.
  const moved = store.documents.get(
    documentIdFor(NAMESPACE, "src/renamed-lib.ts")
  );
  assert.ok(moved);
  assert.equal(moved.renamedFrom, "src/lib.ts");
  assert.equal(moved.blobHash, movedBlob);
  assert.equal(moved.version, 1);
  assert.equal(moved.firstCommitSha, firstCommit);
  assert.equal(
    store.documents.has(documentIdFor(NAMESPACE, "src/lib.ts")),
    false
  );
  const renameTombstone = store.tombstones.find(
    (tombstone) => tombstone.externalId === "src/lib.ts"
  );
  assert.ok(renameTombstone);
  assert.equal(renameTombstone.renamedTo, "src/renamed-lib.ts");
  assert.equal(renameTombstone.tombstoneCommitSha, secondCommit);
  assert.equal(renameTombstone.blobHash, movedBlob);

  // Deleted file: gone from documents and manifest, tombstone explains it.
  assert.equal(
    store.documents.has(documentIdFor(NAMESPACE, "notes.txt")),
    false
  );
  const deleteTombstone = store.tombstones.find(
    (tombstone) => tombstone.externalId === "notes.txt"
  );
  assert.ok(deleteTombstone);
  assert.equal(deleteTombstone.renamedTo, null);
  assert.equal(deleteTombstone.blobHash, notesBlob);
  assert.equal(deleteTombstone.tombstoneCommitSha, secondCommit);

  // Added file with a non-newline-terminated last line.
  const fresh = store.documents.get(documentIdFor(NAMESPACE, "NEW.md"));
  assert.ok(fresh);
  assert.equal(fresh.lineRange.end, 2);

  const manifest = store.manifests.get(report.sourceKey);
  assert.ok(manifest);
  assert.deepEqual(Object.keys(manifest.entries).toSorted(), [
    "NEW.md",
    "README.md",
    "src/app.ts",
    "src/renamed-lib.ts",
  ]);
  assert.equal(manifest.commitSha, secondCommit);

  // Settled state: nothing further to do, tombstones stay historical.
  const tombstoneCount = store.tombstones.length;
  const settled = await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );
  assert.equal(settled.unchanged, 4);
  assert.equal(settled.added, 0);
  assert.equal(settled.ops.length, 2);
  assert.equal(store.tombstones.length, tombstoneCount);
});

it("include patterns scope a namespace without touching other sources", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const report = await Effect.runPromise(
    syncGitSource(
      makeRepository(fixture.repoDir),
      store,
      sourceConfig(fixture.repoDir, {
        include: ["src/**"],
        namespace: "src-only",
      })
    )
  );
  assert.equal(report.scanned, 2);
  assert.equal(report.added, 2);
  assert.ok(store.documents.has(documentIdFor("src-only", "src/app.ts")));
  assert.equal(
    store.documents.has(documentIdFor(NAMESPACE, "src/app.ts")),
    false
  );
});

it("secret and binary detection survives applyDefaultExcludes: false", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const report = await Effect.runPromise(
    syncGitSource(
      makeRepository(fixture.repoDir),
      store,
      sourceConfig(fixture.repoDir, { applyDefaultExcludes: false })
    )
  );
  assert.equal(report.scanned, 10);
  assert.equal(report.added, 6);
  assert.equal(report.skippedBinary, 1);
  assert.equal(report.skippedEmpty, 1);
  assert.equal(report.skippedSecret, 2);
  assert.ok(store.documents.has(documentIdFor(NAMESPACE, "package-lock.json")));
  assert.ok(store.documents.has(documentIdFor(NAMESPACE, "vendor/dep.js")));
  assert.equal(store.documents.has(documentIdFor(NAMESPACE, ".env")), false);
});

it("oversized blobs are skipped as too-large without ingestion", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const report = await Effect.runPromise(
    syncGitSource(
      makeRepository(fixture.repoDir),
      store,
      sourceConfig(fixture.repoDir, {
        include: ["notes.txt"],
        maxBlobBytes: 4,
      })
    )
  );
  assert.equal(report.scanned, 1);
  assert.equal(report.skippedTooLarge, 1);
  assert.equal(report.added, 0);
  assert.equal(store.documents.size, 0);
});

it("URL-embedded credentials are rejected in every form", async () => {
  for (const url of [
    "https://user:token@github.com/owner/repo.git",
    "https://token@github.com/owner/repo.git",
    "http://user:pass@example.com/repo.git",
    "git://token@example.com/repo.git",
    "ssh://user:pass@example.com/repo.git",
  ]) {
    const error = await configFailure({
      namespace: "n",
      ref: "main",
      repositoryUrl: url,
    });
    assert.equal(error.kind, "config", url);
    assert.match(error.message, /must not embed/u, url);
  }
});

it("a large change streams through a bounded read window", async () => {
  // 96 changed files of 768 KiB each: ~72 MiB if read all at once.
  const files = 96;
  const blobBytes = 768 * 1024;
  let held = 0;
  let peakHeld = 0;
  const written: string[] = [];
  const store = createInMemoryGitSourceStore();
  const repository: GitRepository = {
    findBlob: () => Effect.succeed(null),
    listBlobs: () =>
      Effect.succeed(
        Array.from({ length: files }, (_, index) => ({
          blobHash: createHash("sha1").update(String(index)).digest("hex"),
          path: `docs/${String(index).padStart(3, "0")}.md`,
          size: blobBytes,
        }))
      ),
    readBlob: () =>
      Effect.gen(function* read() {
        held += 1;
        peakHeld = Math.max(peakHeld, held);
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              setImmediate(resolve);
            })
        );
        return Buffer.alloc(blobBytes, "a");
      }),
    resolveCommit: () => Effect.succeed("c".repeat(40)),
  };
  const report = await Effect.runPromise(
    syncGitSource(
      repository,
      {
        ...store,
        upsertDocument: (document) =>
          Effect.gen(function* write() {
            yield* Effect.promise(
              () =>
                new Promise<void>((resolve) => {
                  setImmediate(resolve);
                })
            );
            written.push(document.path);
            held -= 1;
            yield* store.upsertDocument(document);
          }),
      },
      { namespace: NAMESPACE, ref: "main", repositoryUrl: "/repo" }
    )
  );
  assert.equal(report.added, files);
  assert.equal(written.length, files);
  assert.deepEqual(
    written,
    written.toSorted(),
    "writes keep the deterministic op order"
  );
  assert.ok(
    peakHeld <= SYNC_READ_CONCURRENCY + 1,
    `held ${peakHeld} blobs at once; the window is ${SYNC_READ_CONCURRENCY}`
  );
});

it("plan emits deterministic orphan deletions for known-live paths without pairing renames", async () => {
  const ops = await Effect.runPromise(
    planGitSource(
      { commitSha: null, entries: {}, sourceKey: "k" },
      [
        { blobHash: "a".repeat(40), path: "docs/kept.md", size: 10 },
        { blobHash: "b".repeat(40), path: "docs/new.md", size: 10 },
      ],
      NAMESPACE,
      [
        "docs/z-removed.md",
        "docs/kept.md",
        "docs/a-removed.md",
        "docs/z-removed.md",
      ]
    )
  );
  assert.deepEqual(
    ops.map((op) => ({
      blobHash: op.blobHash,
      kind: op.kind,
      path: op.kind === "renamed" ? op.toPath : op.path,
    })),
    [
      { blobHash: "a".repeat(40), kind: "added", path: "docs/kept.md" },
      { blobHash: "b".repeat(40), kind: "added", path: "docs/new.md" },
      { blobHash: null, kind: "deleted", path: "docs/a-removed.md" },
      { blobHash: null, kind: "deleted", path: "docs/z-removed.md" },
    ]
  );
  const deletes = ops.filter((op) => op.kind === "deleted");
  for (const op of deletes) {
    assert.equal(op.previous, null);
    assert.equal(op.documentId, documentIdFor(NAMESPACE, op.path));
  }
});

it("fresh-manifest replay tombstones removed and now-skipped docs idempotently", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  let liveLookups = 0;
  const { listLiveExternalIds } = store;
  assert.ok(listLiveExternalIds, "in-memory store lists live external ids");
  const trackedStore = {
    ...store,
    listLiveExternalIds: (namespace: string) => {
      liveLookups += 1;
      return listLiveExternalIds(namespace);
    },
  };
  const config = sourceConfig(fixture.repoDir);

  const first = await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), trackedStore, config)
  );
  assert.equal(first.added, 4);
  assert.equal(first.deleted, 0);
  assert.equal(liveLookups, 1);

  // Routine incremental sync with an existing manifest does not query live ids.
  const incremental = await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), trackedStore, config)
  );
  assert.equal(incremental.unchanged, 4);
  assert.equal(liveLookups, 1);

  // Remove one path and turn another previously-text path into an empty file,
  // then delete the manifest row to simulate a model-switch replay.
  await rm(path.join(fixture.repoDir, "notes.txt"));
  await writeFile(path.join(fixture.repoDir, "src/app.ts"), "");
  const secondCommit = commitAll(fixture.repoDir, "remove and empty");
  store.manifests.delete(first.sourceKey);

  const replay = await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), trackedStore, config)
  );
  assert.equal(liveLookups, 2);
  assert.equal(replay.added, 2);
  assert.equal(replay.deleted, 1);
  assert.equal(replay.renamed, 0);
  assert.equal(replay.commitSha, secondCommit);

  const removedId = documentIdFor(NAMESPACE, "notes.txt");
  const emptiedId = documentIdFor(NAMESPACE, "src/app.ts");
  assert.equal(store.documents.has(removedId), false);
  assert.equal(store.documents.has(emptiedId), false);
  assert.equal(store.documents.size, 2);

  const removedTombstone = store.tombstones.find(
    (entry) => entry.documentId === removedId
  );
  assert.ok(removedTombstone);
  assert.equal(removedTombstone.blobHash, null);
  assert.equal(removedTombstone.contentHash, null);
  assert.equal(removedTombstone.version, null);
  assert.equal(removedTombstone.renamedTo, null);
  assert.equal(removedTombstone.tombstoneCommitSha, secondCommit);

  const emptiedTombstone = store.tombstones.find(
    (entry) => entry.documentId === emptiedId
  );
  assert.ok(emptiedTombstone);
  assert.equal(emptiedTombstone.tombstoneCommitSha, secondCommit);

  // Deleting the manifest and replaying again is a clean no-op for deletions.
  store.manifests.delete(first.sourceKey);
  const secondReplay = await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), trackedStore, config)
  );
  assert.equal(secondReplay.added, 2);
  assert.equal(secondReplay.deleted, 0);
});

it("plan preserves stored documentId for aliased live orphans and skips aliases matching a live path", async () => {
  const aliasedOrphanId = documentIdFor(NAMESPACE, "docs/old-path.md");
  const aliasedKeptId = documentIdFor(NAMESPACE, "docs/kept.md");
  const ops = await Effect.runPromise(
    planGitSource(
      { commitSha: null, entries: {}, sourceKey: "src-key" },
      [{ blobHash: "a".repeat(40), path: "docs/kept.md", size: 10 }],
      NAMESPACE,
      [
        { documentId: aliasedOrphanId, externalId: "alias/old-doc" },
        { documentId: aliasedKeptId, externalId: "alias/kept-doc" },
      ]
    )
  );
  const deletes = ops.filter((op) => op.kind === "deleted");
  assert.deepEqual(deletes, [
    {
      blobHash: null,
      documentId: aliasedOrphanId,
      kind: "deleted",
      path: "alias/old-doc",
      previous: null,
    },
  ]);
});

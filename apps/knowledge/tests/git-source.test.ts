import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { FileSystem } from "effect";

import {
  gitEnvironment,
  gitTransport as transportEffect,
  normalizeRepositoryUrl as normalizeUrlEffect,
} from "../src/git/plumbing.ts";
import type { GitPlumbing } from "../src/git/plumbing.ts";
import {
  GIT_SOURCE_TOKEN_ENV,
  GIT_SOURCE_TOKEN_FILE_ENV,
  GitRepositoryLive,
  openGitRepository as openRepositoryEffect,
  resolveGitSourceTokenFromEnv as resolveTokenEffect,
  syncGitRepository as syncRepositoryEffect,
} from "../src/git/repository.ts";
import {
  assessBlob,
  canonicalSourceUrl as canonicalUrlEffect,
  classifyContent,
  createInMemoryGitSourceStore,
  DEFAULT_EXCLUDE_PATTERNS,
  deriveSourceKey,
  documentIdFor,
  filterGitTree,
  isBinaryExtension,
  isDefaultExcluded,
  looksSecretNamed,
  matchGitPath as matchPathEffect,
  planGitSource as planEffect,
  resolveGitSourceConfig as resolveConfigEffect,
  sha256Hex,
  sniffBinary,
  SYNC_READ_CONCURRENCY,
  syncGitSource as syncEffect,
} from "../src/git/sync.ts";
import type {
  GitManifestEntry,
  GitRepository,
  GitSourceConfig,
} from "../src/git/sync.ts";
import {
  buildIngestJob as buildJobEffect,
  GIT_INGEST_JOB_KIND,
} from "../src/git/versions.ts";

const runSync =
  <P extends unknown[], A, E>(operation: (...args: P) => Effect.Effect<A, E>) =>
  (...args: P): A =>
    Effect.runSync(operation(...args));

const runGit =
  <P extends unknown[], A, E>(
    operation: (
      ...args: P
    ) => Effect.Effect<A, E, GitPlumbing | FileSystem.FileSystem>
  ) =>
  (...args: P) =>
    Effect.runPromise(
      operation(...args).pipe(Effect.provide(GitRepositoryLive))
    );

const buildIngestJob = runSync(buildJobEffect);
const canonicalSourceUrl = runSync(canonicalUrlEffect);
const gitTransport = runSync(transportEffect);
const matchGitPath = runSync(matchPathEffect);
const normalizeRepositoryUrl = runSync(normalizeUrlEffect);
const planGitSource = runSync(planEffect);
const resolveGitSourceConfig = runSync(resolveConfigEffect);
const openGitRepository = runGit(openRepositoryEffect);
const resolveGitSourceTokenFromEnv = runGit(resolveTokenEffect);
const syncGitRepository = runGit(syncRepositoryEffect);
const syncGitSource = (...args: Parameters<typeof syncEffect>) =>
  Effect.runPromise(syncEffect(...args));

const NAMESPACE = "git-source-test";

const git = (repoDir: string, args: string[]): Buffer =>
  execFileSync("git", args, {
    cwd: repoDir,
    encoding: "buffer",
    stdio: ["ignore", "pipe", "ignore"],
  });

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
  return git(repoDir, ["rev-parse", "HEAD"]).toString("utf-8").trim();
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
  cacheDir: string;
  cleanup: () => Promise<void>;
  repoDir: string;
  root: string;
}> => {
  const root = await mkdtemp(path.join(tmpdir(), "git-source-test-"));
  const repoDir = path.join(root, "repo");
  const cacheDir = path.join(root, "cache");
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
    cacheDir,
    cleanup: () => rm(root, { force: true, recursive: true }),
    repoDir,
    root,
  };
};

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

it("config validation: urls, refs, namespace, patterns, token", () => {
  assert.deepEqual(
    resolveGitSourceConfig({
      namespace: "docs",
      ref: "main",
      repositoryUrl: "git@github.com:owner/repo.git",
    }).repositoryUrl,
    "ssh://git@github.com/owner/repo.git"
  );

  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "main",
        repositoryUrl: "not a url",
      }),
    /repositoryUrl/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "-c",
        repositoryUrl: "/tmp/x",
      }),
    /invalid git ref/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "a..b",
        repositoryUrl: "/tmp/x",
      }),
    /invalid git ref/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "HEAD@{0}",
        repositoryUrl: "/tmp/x",
      }),
    /invalid git ref/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "x.lock",
        repositoryUrl: "/tmp/x",
      }),
    /invalid git ref/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "bad namespace!",
        ref: "main",
        repositoryUrl: "/tmp/x",
      }),
    /invalid namespace/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        include: [],
        namespace: "n",
        ref: "main",
        repositoryUrl: "/tmp/x",
      }),
    /include/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        exclude: ["ok", ""],
        namespace: "n",
        ref: "main",
        repositoryUrl: "/tmp/x",
      }),
    /exclude/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        maxBlobBytes: 0,
        namespace: "n",
        ref: "main",
        repositoryUrl: "/tmp/x",
      }),
    /maxBlobBytes/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "main",
        repositoryUrl: "/tmp/x",
        token: "short",
      }),
    /token/u
  );
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "main",
        repositoryUrl: "/tmp/x",
        token: "has space",
      }),
    /token/u
  );
});

it("token is carried in env-scoped git config, never in argv or plain env", () => {
  const withToken = gitEnvironment("https", "ghp_super-secret-token-123456");
  assert.equal(withToken.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(withToken.env.GIT_ALLOW_PROTOCOL, "https");
  assert.equal(
    withToken.env.GIT_CONFIG_KEY_0,
    "http.https://github.com/.extraheader"
  );
  assert.equal(withToken.env.GIT_CONFIG_VALUE_0, undefined);
  assert.match(
    withToken.secrets.GIT_CONFIG_VALUE_0 ?? "",
    /^Authorization: Basic /u
  );
  assert.equal(
    withToken.secrets.GIT_CONFIG_VALUE_0?.includes(
      "ghp_super-secret-token-123456"
    ),
    false
  );
  const withoutToken = gitEnvironment("https");
  assert.equal(withoutToken.env.GIT_CONFIG_COUNT, undefined);
  assert.equal(withoutToken.env.GIT_TERMINAL_PROMPT, "0");
});

it("git sends the token header to github.com and nowhere else", () => {
  const { env, secrets } = gitEnvironment(
    "https",
    "ghp_super-secret-token-123456"
  );
  const headerFor = (url: string): string | null => {
    try {
      return execFileSync(
        "git",
        ["config", "--get-urlmatch", "http.extraheader", url],
        {
          encoding: "utf-8",
          env: { ...process.env, ...env, ...secrets },
          stdio: ["ignore", "pipe", "ignore"],
        }
      ).trim();
    } catch {
      return null;
    }
  };
  assert.match(
    headerFor("https://github.com/gwkline/homelab") ?? "",
    /^Authorization: Basic /u
  );
  for (const url of [
    "https://attacker.example/gwkline/homelab",
    "https://github.com.attacker.example/x/y",
    "http://github.com/gwkline/homelab",
    "https://gist.github.com/x",
  ]) {
    assert.equal(headerFor(url), null, url);
  }
});

it("git may only use the repository's own transport", async ({
  onTestFinished,
}) => {
  assert.equal(gitTransport("https://github.com/gwkline/homelab"), "https");
  assert.equal(gitTransport("git@github.com:gwkline/homelab.git"), "ssh");
  assert.equal(gitTransport("/srv/repos/notes"), "file");
  assert.equal(gitTransport("file:///srv/repos/notes"), "file");

  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  assert.throws(
    () =>
      execFileSync(
        "git",
        ["clone", "--bare", fixture.repoDir, path.join(fixture.root, "copy")],
        {
          env: { ...process.env, ...gitEnvironment("https").env },
          stdio: "pipe",
        }
      ),
    /transport 'file' not allowed/u,
    "an https-only git refuses a local path"
  );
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

it("glob matching covers **, dir subtrees, bare names, and anchoring", () => {
  assert.equal(matchGitPath("**", "any/where.md"), true);
  assert.equal(matchGitPath("*.md", "docs/a.md"), true);
  assert.equal(matchGitPath("*.md", "docs/a.txt"), false);
  assert.equal(matchGitPath("src/**", "src/a/b.ts"), true);
  assert.equal(matchGitPath("src/**", "other/x.ts"), false);
  assert.equal(matchGitPath("docs/", "docs/x.md"), true);
  assert.equal(matchGitPath("docs/", "other/x.md"), false);
  assert.equal(matchGitPath("**/*.ts", "a.ts"), true);
  assert.equal(matchGitPath("**/*.ts", "x/y.ts"), true);
  assert.equal(matchGitPath("/README.md", "README.md"), true);
  assert.equal(matchGitPath("/README.md", "docs/README.md"), false);
  assert.equal(matchGitPath("vendor", "vendor/x.js"), true);
  assert.equal(matchGitPath("vendor", "src/vendor/y.js"), true);
  assert.equal(matchGitPath("vendor", "src/myvendor.js"), false);
  assert.equal(matchGitPath("a/**/b.ts", "a/b.ts"), true);
  assert.equal(matchGitPath("a/**/b.ts", "a/x/y/b.ts"), true);
  assert.equal(matchGitPath("?.ts", "a.ts"), true);
  assert.equal(matchGitPath("?.ts", "ab.ts"), false);
  assert.equal(matchGitPath(".env.*", ".env.local"), true);
  assert.throws(() => matchGitPath("", "x"), /invalid path pattern/u);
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

it("canonical URLs are commit-pinned per forge and file:// for local", () => {
  const sha = "a".repeat(40);
  assert.equal(
    canonicalSourceUrl("https://github.com/owner/repo.git", sha, "a/b.md"),
    `https://github.com/owner/repo/blob/${sha}/a/b.md`
  );
  assert.equal(
    canonicalSourceUrl("https://gitlab.com/owner/repo", sha, "a.md"),
    `https://gitlab.com/owner/repo/-/blob/${sha}/a.md`
  );
  assert.equal(
    canonicalSourceUrl("https://bitbucket.org/owner/repo", sha, "a.md"),
    `https://bitbucket.org/owner/repo/src/${sha}/a.md`
  );
  assert.equal(
    canonicalSourceUrl("git@github.com:owner/repo.git", sha, "a.md"),
    `https://github.com/owner/repo/blob/${sha}/a.md`
  );
  assert.equal(
    canonicalSourceUrl("/tmp/repo", sha, "a.md"),
    pathToFileURL(path.join("/tmp/repo", "a.md")).href
  );
});

it("tree filtering: include, exclude, and default exclusions compose", () => {
  const resolved = resolveGitSourceConfig({
    exclude: ["src/legacy/**"],
    include: ["**"],
    namespace: "n",
    ref: "main",
    repositoryUrl: "/tmp/r",
  });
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

it("plan diffs add/change/delete/rename and skips unchanged blobs", () => {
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
  const ops = planGitSource(manifest, tree, NAMESPACE);
  const kinds = Object.fromEntries(ops.map((op) => [op.kind, op]));
  assert.ok(kinds["unchanged"]);
  assert.ok(kinds["added"]);
  assert.ok(kinds["modified"]);
  assert.ok(kinds["renamed"]);
  // The deleted old.txt blob reappearing at moved.ts is the rename; no
  // plain deletion remains.
  assert.equal(
    ops.some((op) => op.kind === "deleted"),
    false
  );
  if (kinds["renamed"]?.kind === "renamed") {
    assert.equal(kinds["renamed"].fromPath, "old.txt");
    assert.equal(kinds["renamed"].toPath, "moved.ts");
    assert.equal(
      kinds["renamed"].documentId,
      documentIdFor(NAMESPACE, "moved.ts")
    );
  } else {
    assert.fail("expected rename op");
  }
  assert.deepEqual(planGitSource(manifest, tree, NAMESPACE), ops);
});

it("plan keeps copies as separate adds (same blob, both paths live)", () => {
  const ops = planGitSource(
    { commitSha: null, entries: {}, sourceKey: "k" },
    [
      { blobHash: "f".repeat(40), path: "a.txt", size: 1 },
      { blobHash: "f".repeat(40), path: "b.txt", size: 1 },
    ],
    NAMESPACE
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
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const config = sourceConfig(fixture.repoDir);
  const report = await syncGitSource(repository, store, config);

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

  const commit = git(fixture.repoDir, ["rev-parse", "HEAD"])
    .toString("utf-8")
    .trim();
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
    git(fixture.repoDir, ["rev-parse", "HEAD:README.md"])
      .toString("utf-8")
      .trim()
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
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const config = sourceConfig(fixture.repoDir);
  const first = await syncGitSource(repository, store, config);
  const readmeBefore = store.documents.get(
    documentIdFor(NAMESPACE, "README.md")
  );
  assert.ok(readmeBefore);

  const second = await syncGitSource(repository, store, config);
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
  const open = (): Promise<GitRepository> =>
    openGitRepository({
      cacheDir: fixture.cacheDir,
      repositoryUrl: fixture.repoDir,
    });
  const firstRepository = await open();
  await syncGitSource(firstRepository, store, config);
  const firstCommit = git(fixture.repoDir, ["rev-parse", "HEAD"])
    .toString("utf-8")
    .trim();
  const originalApp = store.documents.get(
    documentIdFor(NAMESPACE, "src/app.ts")
  );
  assert.ok(originalApp);
  const movedBlob = git(fixture.repoDir, ["rev-parse", "HEAD:src/lib.ts"])
    .toString("utf-8")
    .trim();
  const notesBlob = git(fixture.repoDir, ["rev-parse", "HEAD:notes.txt"])
    .toString("utf-8")
    .trim();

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

  const repository = await open();
  const report = await syncGitSource(repository, store, config);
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
  const settledRepository = await open();
  const settled = await syncGitSource(settledRepository, store, config);
  assert.equal(settled.unchanged, 4);
  assert.equal(settled.added, 0);
  assert.equal(settled.ops.length, 2);
  assert.equal(store.tombstones.length, tombstoneCount);
});

it("syncGitRepository drives clone/fetch + sync end to end", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const report = await syncGitRepository(
    store,
    sourceConfig(fixture.repoDir, { cacheDir: fixture.cacheDir })
  );
  assert.equal(report.added, 4);
  assert.equal(store.documents.size, 4);
});

it("include patterns scope a namespace without touching other sources", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const report = await syncGitSource(
    repository,
    store,
    sourceConfig(fixture.repoDir, {
      include: ["src/**"],
      namespace: "src-only",
    })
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
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const report = await syncGitSource(
    repository,
    store,
    sourceConfig(fixture.repoDir, { applyDefaultExcludes: false })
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
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const report = await syncGitSource(
    repository,
    store,
    sourceConfig(fixture.repoDir, {
      include: ["notes.txt"],
      maxBlobBytes: 4,
    })
  );
  assert.equal(report.scanned, 1);
  assert.equal(report.skippedTooLarge, 1);
  assert.equal(report.added, 0);
  assert.equal(store.documents.size, 0);
});

it("normalized URLs cover scp syntax and reject garbage", () => {
  assert.equal(
    normalizeRepositoryUrl("git@github.com:owner/repo.git"),
    "ssh://git@github.com/owner/repo.git"
  );
  assert.equal(normalizeRepositoryUrl("/srv/git/repo"), "/srv/git/repo");
  assert.equal(
    normalizeRepositoryUrl("https://github.com/owner/repo.git"),
    "https://github.com/owner/repo.git"
  );
  // ssh usernames are real account names and stay allowed.
  assert.equal(
    normalizeRepositoryUrl("ssh://git@github.com/owner/repo.git"),
    "ssh://git@github.com/owner/repo.git"
  );
  assert.throws(() => normalizeRepositoryUrl(""), /repository URL/u);
  assert.throws(
    () => normalizeRepositoryUrl("ftp://example.com/repo"),
    /protocol/u
  );
  assert.throws(
    () => normalizeRepositoryUrl("relative/path"),
    /repository URL/u
  );
});

it("URL-embedded credentials are rejected in every form", () => {
  for (const url of [
    "https://user:token@github.com/owner/repo.git",
    "https://token@github.com/owner/repo.git",
    "http://user:pass@example.com/repo.git",
    "git://token@example.com/repo.git",
    "ssh://user:pass@example.com/repo.git",
  ]) {
    assert.throws(() => normalizeRepositoryUrl(url), /must not embed/u, url);
  }
  assert.throws(
    () =>
      resolveGitSourceConfig({
        namespace: "n",
        ref: "main",
        repositoryUrl: "https://token@github.com/owner/repo.git",
      }),
    /must not embed/u
  );
});

it("token resolution: env file first, then raw env, then none", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "git-source-token-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const tokenFile = path.join(root, "token");
  await writeFile(tokenFile, "ghp_file-mounted-token-1234\n");

  assert.equal(
    await resolveGitSourceTokenFromEnv({
      [GIT_SOURCE_TOKEN_FILE_ENV]: tokenFile,
    }),
    "ghp_file-mounted-token-1234"
  );
  assert.equal(
    await resolveGitSourceTokenFromEnv({
      [GIT_SOURCE_TOKEN_FILE_ENV]: tokenFile,
      [GIT_SOURCE_TOKEN_ENV]: "ghp_raw-env-token-123456",
    }),
    "ghp_file-mounted-token-1234"
  );
  assert.equal(
    await resolveGitSourceTokenFromEnv({
      [GIT_SOURCE_TOKEN_ENV]: "ghp_raw-env-token-123456",
    }),
    "ghp_raw-env-token-123456"
  );
  assert.equal(await resolveGitSourceTokenFromEnv({}), null);
  assert.equal(
    await resolveGitSourceTokenFromEnv({
      [GIT_SOURCE_TOKEN_ENV]: "",
    }),
    null
  );

  await assert.rejects(
    () =>
      resolveGitSourceTokenFromEnv({
        [GIT_SOURCE_TOKEN_FILE_ENV]: path.join(root, "missing"),
      }),
    /cannot read/u
  );
  const emptyFile = path.join(root, "empty");
  await writeFile(emptyFile, "\n");
  await assert.rejects(
    () =>
      resolveGitSourceTokenFromEnv({ [GIT_SOURCE_TOKEN_FILE_ENV]: emptyFile }),
    /is empty/u
  );
  await assert.rejects(
    () => resolveGitSourceTokenFromEnv({ [GIT_SOURCE_TOKEN_ENV]: "short" }),
    /token/u
  );
});

it("clone failures are loud and never leak the token", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "git-source-clone-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const missing = path.join(root, "missing-repo");
  const token = "ghp_clone-failure-token-12345";
  // Empty strings read as "unset" to the resolver, so static keys restore
  // cleanly without dynamic deletes.
  const previousFile = process.env.GIT_SOURCE_TOKEN_FILE;
  const previousRaw = process.env.GIT_SOURCE_TOKEN;
  process.env.GIT_SOURCE_TOKEN_FILE = "";
  process.env.GIT_SOURCE_TOKEN = token;
  onTestFinished(() => {
    process.env.GIT_SOURCE_TOKEN_FILE = previousFile ?? "";
    process.env.GIT_SOURCE_TOKEN = previousRaw ?? "";
  });
  const store = createInMemoryGitSourceStore();
  await assert.rejects(
    () =>
      syncGitRepository(store, {
        cacheDir: path.join(root, "cache"),
        namespace: "n",
        ref: "main",
        repositoryUrl: missing,
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /git clone failed/u);
      assert.equal(error.message.includes(token), false);
      return true;
    }
  );
  // The failed clone leaves no cache entry to poison the next attempt.
  assert.equal(store.documents.size, 0);
});

const startGitHttpServer = (
  projectRoot: string,
  rejectAuthorization: boolean
): Promise<{ close: () => Promise<void>; url: string }> =>
  new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      if (rejectAuthorization && request.headers.authorization !== undefined) {
        response.writeHead(401, {
          "content-type": "text/plain",
          "www-authenticate": 'Basic realm="git"',
        });
        response.end(
          "Invalid username or token. Password authentication is not supported for Git operations.\n"
        );
        return;
      }
      const host = request.headers.host ?? "127.0.0.1";
      const url = new URL(request.url ?? "/", `http://${host}`);
      const child = spawn("git", ["http-backend"], {
        env: {
          ...process.env,
          CONTENT_LENGTH: request.headers["content-length"] ?? "",
          CONTENT_TYPE: request.headers["content-type"] ?? "",
          GIT_HTTP_EXPORT_ALL: "1",
          GIT_PROJECT_ROOT: projectRoot,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.startsWith("?")
            ? url.search.slice(1)
            : url.search,
          REQUEST_METHOD: request.method ?? "GET",
        },
      });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      child.on("error", (error) => {
        response.writeHead(500);
        response.end(error.message);
      });
      child.on("close", () => {
        const output = Buffer.concat(chunks);
        const split = output.indexOf("\r\n\r\n");
        if (split === -1) {
          response.writeHead(500);
          response.end("git http-backend produced no headers");
          return;
        }
        const headers: Record<string, string> = {};
        let status = 200;
        for (const line of output
          .subarray(0, split)
          .toString("utf-8")
          .split("\r\n")) {
          const colon = line.indexOf(":");
          if (colon === -1) {
            continue;
          }
          const name = line.slice(0, colon).trim();
          const value = line.slice(colon + 1).trim();
          if (name.toLowerCase() === "status") {
            status = Math.trunc(Number(value)) || 200;
          } else {
            headers[name] = value;
          }
        }
        response.writeHead(status, headers);
        response.end(output.subarray(split + 4));
      });
      request.pipe(child.stdin);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("git http server did not bind a TCP port"));
        return;
      }
      resolve({
        close: () =>
          new Promise((done, fail) => {
            server.close((error) => {
              if (error) {
                fail(error);
              } else {
                done();
              }
            });
          }),
        url: `http://127.0.0.1:${address.port}`,
      });
    });
    server.on("error", reject);
  });

it(
  "a rejected token still clones a repository that allows anonymous reads",
  {
    timeout: 15_000,
  },
  async ({ onTestFinished }) => {
    const fixture = await createFixtureRepository();
    onTestFinished(fixture.cleanup);
    const exported = path.join(fixture.repoDir, "..", "export");
    await mkdir(exported, { recursive: true });
    execFileSync("git", [
      "clone",
      "--bare",
      fixture.repoDir,
      path.join(exported, "docs.git"),
    ]);
    const server = await startGitHttpServer(exported, true);
    onTestFinished(() => server.close());
    const token = "ghp_rejected-public-clone-token";
    const previousFile = process.env.GIT_SOURCE_TOKEN_FILE;
    const previousRaw = process.env.GIT_SOURCE_TOKEN;
    process.env.GIT_SOURCE_TOKEN_FILE = "";
    process.env.GIT_SOURCE_TOKEN = token;
    onTestFinished(() => {
      process.env.GIT_SOURCE_TOKEN_FILE = previousFile ?? "";
      process.env.GIT_SOURCE_TOKEN = previousRaw ?? "";
    });
    const store = createInMemoryGitSourceStore();
    await syncGitRepository(store, {
      cacheDir: path.join(fixture.repoDir, "..", "public-cache"),
      namespace: NAMESPACE,
      ref: "main",
      repositoryUrl: `${server.url}/docs.git`,
    });
    assert.ok(store.documents.size > 0);
    assert.equal(
      [...store.documents.values()].some((document) =>
        document.text.includes(token)
      ),
      false
    );
  }
);

it(
  "a rejected token still fails a repository that requires credentials",
  {
    timeout: 15_000,
  },
  async ({ onTestFinished }) => {
    const root = await mkdtemp(path.join(tmpdir(), "git-source-private-"));
    onTestFinished(() => rm(root, { force: true, recursive: true }));
    const token = "ghp_rejected-private-clone-token";
    const previousFile = process.env.GIT_SOURCE_TOKEN_FILE;
    const previousRaw = process.env.GIT_SOURCE_TOKEN;
    process.env.GIT_SOURCE_TOKEN_FILE = "";
    process.env.GIT_SOURCE_TOKEN = token;
    onTestFinished(() => {
      process.env.GIT_SOURCE_TOKEN_FILE = previousFile ?? "";
      process.env.GIT_SOURCE_TOKEN = previousRaw ?? "";
    });
    // Reject every request, including anonymous ones, the way a private GitHub
    // repository answers a bad token and then a missing token.
    const closed = createServer((_request, response) => {
      response.writeHead(401, {
        "content-type": "text/plain",
        "www-authenticate": 'Basic realm="git"',
      });
      response.end(
        "Invalid username or token. Password authentication is not supported for Git operations.\n"
      );
    });
    await new Promise<void>((resolve, reject) => {
      closed.listen(0, "127.0.0.1", () => resolve());
      closed.on("error", reject);
    });
    onTestFinished(
      () =>
        new Promise<void>((done, fail) => {
          closed.close((error) => {
            if (error) {
              fail(error);
            } else {
              done();
            }
          });
        })
    );
    const address = closed.address();
    assert.ok(address !== null && typeof address !== "string");
    const store = createInMemoryGitSourceStore();
    await assert.rejects(
      () =>
        syncGitRepository(store, {
          cacheDir: path.join(root, "cache"),
          namespace: NAMESPACE,
          ref: "main",
          repositoryUrl: `http://127.0.0.1:${address.port}/docs.git`,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /git clone failed: authentication failed/u);
        assert.equal(error.message.includes(token), false);
        return true;
      }
    );
    assert.equal(store.documents.size, 0);
  }
);

it("documents convert to worker-shaped ingest jobs deterministically", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  await syncGitRepository(
    store,
    sourceConfig(fixture.repoDir, { cacheDir: fixture.cacheDir })
  );
  const readme = store.documents.get(documentIdFor(NAMESPACE, "README.md"));
  assert.ok(readme);

  const job = buildIngestJob(readme);
  assert.equal(job.kind, GIT_INGEST_JOB_KIND);
  assert.equal(job.kind, "document-version");
  // The worker's identifier pattern for job ids and kinds.
  assert.match(job.jobId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
  assert.equal(job.jobId, `git-${readme.documentId}-v1`);
  assert.deepEqual(buildIngestJob(readme), job);

  const payload = job.payload as Record<string, unknown>;
  // Exactly the fields the pipeline's parseDocumentVersionPayload reads.
  assert.equal(payload["content"], readme.text);
  assert.equal(payload["documentId"], readme.documentId);
  assert.equal(payload["externalId"], "README.md");
  assert.equal(payload["format"], "markdown");
  assert.equal(payload["namespace"], NAMESPACE);
  assert.equal(payload["source"], "git");
  assert.equal(payload["title"], "Fixture repo");
  assert.equal(payload["url"], readme.url);
  assert.equal(payload["versionId"], `${readme.documentId}-v1`);

  const provenance = payload["provenance"] as Record<string, unknown>;
  assert.equal(provenance["commitSha"], readme.commitSha);
  assert.equal(provenance["blobHash"], readme.blobHash);
  assert.equal(provenance["path"], "README.md");
  assert.equal(provenance["repositoryUrl"], fixture.repoDir);
  assert.equal(provenance["ref"], "main");
  assert.equal(provenance["firstCommitSha"], readme.firstCommitSha);
  assert.equal(provenance["previousBlobHash"], null);
  assert.equal(provenance["renamedFrom"], null);
  assert.deepEqual(provenance["lineRange"], { end: 3, start: 1 });

  // A modified file yields a distinct job id for its new version while
  // the payload keeps the lineage fields the manifest diff produced.
  await writeFixtureFile(
    fixture.repoDir,
    "README.md",
    "# Fixture repo v2\n\nChanged.\n"
  );
  commitAll(fixture.repoDir, "modify readme");
  await syncGitRepository(
    store,
    sourceConfig(fixture.repoDir, { cacheDir: fixture.cacheDir })
  );
  const updated = store.documents.get(documentIdFor(NAMESPACE, "README.md"));
  assert.ok(updated);
  const nextJob = buildIngestJob(updated);
  assert.notEqual(nextJob.jobId, job.jobId);
  assert.equal(nextJob.jobId, `git-${readme.documentId}-v2`);
  const nextPayload = nextJob.payload as Record<string, unknown>;
  const nextProvenance = nextPayload["provenance"] as Record<string, unknown>;
  assert.equal(nextProvenance["previousBlobHash"], readme.blobHash);
  assert.equal(nextProvenance["previousContentHash"], readme.contentHash);
  assert.equal(nextPayload["format"], "markdown");
});

it("a 256-character branch resolves from the clone and after refresh", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const ref = `${"a".repeat(127)}/${"b".repeat(128)}`;
  git(fixture.repoDir, ["switch", "-c", ref]);
  const options = {
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  };
  const cloned = await openGitRepository(options);
  const first = git(fixture.repoDir, ["rev-parse", "HEAD"]).toString().trim();
  assert.equal(await Effect.runPromise(cloned.resolveCommit(ref)), first);

  await writeFixtureFile(fixture.repoDir, "README.md", "# Next version\n");
  const second = commitAll(fixture.repoDir, "advance long branch");
  const refreshed = await openGitRepository(options);
  assert.equal(await Effect.runPromise(refreshed.resolveCommit(ref)), second);
});

it("empty and missing refs fail loudly", async ({ onTestFinished }) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const commit = await Effect.runPromise(repository.resolveCommit("main"));
  assert.match(commit, /^[0-9a-f]{40}$/u);
  await assert.rejects(
    () => Effect.runPromise(repository.resolveCommit("no-such-branch")),
    /not found/u
  );
  const blobs = await Effect.runPromise(repository.listBlobs(commit));
  assert.ok(blobs.length >= 6);
  const readme = blobs.find((entry) => entry.path === "README.md");
  assert.ok(readme);
  assert.equal(typeof readme.size, "number");
  const blob = await Effect.runPromise(repository.readBlob(readme.blobHash));
  assert.equal(
    Buffer.from(blob).toString("utf-8").startsWith("# Fixture repo"),
    true
  );
  const image = blobs.find((entry) => entry.path === "assets/logo.png");
  assert.ok(image);
  assert.deepEqual(
    await Effect.runPromise(repository.readBlob(image.blobHash)),
    PNG_BYTES
  );
});

it("findBlob resolves one path, literally, without listing the tree", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const repository = await openGitRepository({
    cacheDir: fixture.cacheDir,
    repositoryUrl: fixture.repoDir,
  });
  const commit = await Effect.runPromise(repository.resolveCommit("main"));
  const nested = await Effect.runPromise(
    repository.findBlob(commit, "src/app.ts")
  );
  const listed = (await Effect.runPromise(repository.listBlobs(commit))).find(
    (entry) => entry.path === "src/app.ts"
  );
  assert.deepEqual(nested, listed);
  assert.equal(
    await Effect.runPromise(repository.findBlob(commit, "src/missing.ts")),
    null
  );
  assert.equal(
    await Effect.runPromise(repository.findBlob(commit, "src/*.ts")),
    null,
    "glob characters are part of the path, not a pattern"
  );
  assert.equal(
    await Effect.runPromise(repository.findBlob(commit, "src")),
    null,
    "a directory is not a blob"
  );
});

it("a large change streams through a bounded read window", async () => {
  // 96 changed files of 768 KiB each: ~72 MiB if read all at once.
  const files = 96;
  const blobBytes = 768 * 1024;
  let held = 0;
  let peakHeld = 0;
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
      Effect.promise(async () => {
        held += 1;
        peakHeld = Math.max(peakHeld, held);
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
        return Buffer.alloc(blobBytes, "a");
      }),
    resolveCommit: () => Effect.succeed("c".repeat(40)),
  };
  const written: string[] = [];
  const store = createInMemoryGitSourceStore();
  const report = await syncGitSource(
    repository,
    {
      ...store,
      upsertDocument: (document) =>
        Effect.promise(async () => {
          await new Promise((resolve) => {
            setImmediate(resolve);
          });
          written.push(document.path);
          held -= 1;
        }),
    },
    { namespace: NAMESPACE, ref: "main", repositoryUrl: "/repo" }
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

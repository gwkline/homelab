import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { parseLsTreeOutput } from "../../src/git/plumbing.ts";
import {
  createInMemoryGitSourceStore,
  documentIdFor,
  gitSourceError,
  syncGitSource,
} from "../../src/git/sync.ts";
import type { GitRepository, GitSourceConfig } from "../../src/git/sync.ts";
import {
  buildIngestJob,
  GIT_INGEST_JOB_KIND,
  ingestJobIdFor,
  ingestVersionIdFor,
} from "../../src/git/versions.ts";

const NAMESPACE = "git-versions-test";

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

const writeFixtureFile = async (
  repoDir: string,
  relativePath: string,
  content: string
): Promise<void> => {
  const target = path.join(repoDir, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
};

const createFixtureRepository = async (): Promise<{
  cleanup: () => Promise<void>;
  repoDir: string;
}> => {
  const root = await mkdtemp(path.join(tmpdir(), "git-versions-test-"));
  const repoDir = path.join(root, "repo");
  await mkdir(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  await writeFixtureFile(
    repoDir,
    "README.md",
    "# Fixture repo\n\nUsed by the git-versions tests.\n"
  );
  await writeFixtureFile(repoDir, "src/lib.ts", "export const answer = 42;\n");
  commitAll(repoDir, "initial");
  return {
    cleanup: () => rm(root, { force: true, recursive: true }),
    repoDir,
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

const sourceConfig = (repoDir: string): GitSourceConfig => ({
  namespace: NAMESPACE,
  ref: "main",
  repositoryUrl: repoDir,
});

it("documents convert to worker-shaped ingest jobs deterministically", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const config = sourceConfig(fixture.repoDir);
  await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );
  const readme = store.documents.get(documentIdFor(NAMESPACE, "README.md"));
  assert.ok(readme);

  const job = await Effect.runPromise(buildIngestJob(readme));
  assert.equal(job.kind, GIT_INGEST_JOB_KIND);
  assert.equal(job.kind, "document-version");
  // The worker's identifier pattern for job ids and kinds.
  assert.match(job.jobId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
  assert.equal(job.jobId, `git-${readme.documentId}-v1`);
  assert.equal(job.jobId, ingestJobIdFor(readme));
  assert.deepEqual(
    await Effect.runPromise(buildIngestJob(readme)),
    job,
    "the same document emits the same job"
  );

  const { payload } = job;
  // Exactly the fields the pipeline's parseDocumentVersionPayload reads.
  assert.equal(payload.content, readme.text);
  assert.equal(payload.documentId, readme.documentId);
  assert.equal(payload.externalId, "README.md");
  assert.equal(payload.format, "markdown");
  assert.equal(payload.namespace, NAMESPACE);
  assert.equal(payload.source, "git");
  assert.equal(payload.title, "Fixture repo");
  assert.equal(payload.url, readme.url);
  assert.equal(payload.versionId, `${readme.documentId}-v1`);
  assert.equal(payload.versionId, ingestVersionIdFor(readme));

  assert.equal(payload.provenance.commitSha, readme.commitSha);
  assert.equal(payload.provenance.blobHash, readme.blobHash);
  assert.equal(payload.provenance.path, "README.md");
  assert.equal(payload.provenance.repositoryUrl, fixture.repoDir);
  assert.equal(payload.provenance.ref, "main");
  assert.equal(payload.provenance.firstCommitSha, readme.firstCommitSha);
  assert.equal(payload.provenance.previousBlobHash, null);
  assert.equal(payload.provenance.renamedFrom, null);
  assert.deepEqual(payload.provenance.lineRange, { end: 3, start: 1 });

  // A modified file yields a distinct job id for its new version while
  // the payload keeps the lineage fields the manifest diff produced.
  await writeFixtureFile(
    fixture.repoDir,
    "README.md",
    "# Fixture repo v2\n\nChanged.\n"
  );
  commitAll(fixture.repoDir, "modify readme");
  await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );
  const updated = store.documents.get(documentIdFor(NAMESPACE, "README.md"));
  assert.ok(updated);
  const nextJob = await Effect.runPromise(buildIngestJob(updated));
  assert.notEqual(nextJob.jobId, job.jobId);
  assert.equal(nextJob.jobId, `git-${readme.documentId}-v2`);
  assert.equal(nextJob.payload.provenance.previousBlobHash, readme.blobHash);
  assert.equal(
    nextJob.payload.provenance.previousContentHash,
    readme.contentHash
  );
  assert.equal(nextJob.payload.format, "markdown");
});

it("a rename yields a fresh version whose job carries the old path", async ({
  onTestFinished,
}) => {
  const fixture = await createFixtureRepository();
  onTestFinished(fixture.cleanup);
  const store = createInMemoryGitSourceStore();
  const config = sourceConfig(fixture.repoDir);
  await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );
  const original = store.documents.get(documentIdFor(NAMESPACE, "src/lib.ts"));
  assert.ok(original);

  git(fixture.repoDir, ["mv", "src/lib.ts", "src/moved-lib.ts"]);
  const moveCommit = commitAll(fixture.repoDir, "move lib");
  await Effect.runPromise(
    syncGitSource(makeRepository(fixture.repoDir), store, config)
  );

  const moved = store.documents.get(
    documentIdFor(NAMESPACE, "src/moved-lib.ts")
  );
  assert.ok(moved);
  const job = await Effect.runPromise(buildIngestJob(moved));
  assert.equal(job.kind, GIT_INGEST_JOB_KIND);
  assert.equal(job.jobId, `git-${moved.documentId}-v1`);
  assert.equal(job.payload.provenance.renamedFrom, "src/lib.ts");
  assert.equal(job.payload.provenance.previousBlobHash, original.blobHash);
  assert.equal(job.payload.provenance.commitSha, moveCommit);
  assert.equal(job.payload.provenance.lineRange.end, 1);
  assert.equal(
    store.documents.has(documentIdFor(NAMESPACE, "src/lib.ts")),
    false
  );
});

it("a malformed document fails as a typed error, not a throw", async () => {
  const error = await Effect.runPromise(Effect.flip(buildIngestJob({})));
  assert.equal(error._tag, "GitSourceError");
  assert.equal(error.kind, "decode");
});

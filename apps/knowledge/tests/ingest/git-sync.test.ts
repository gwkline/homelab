import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import {
  createMemoryManifestStore,
  syncGitSourceDocuments,
} from "../../server/ingest/git-sync.ts";
import { createMemoryIngestStore } from "../../server/ingest/memory-store.ts";
import { createMemoryPipelineSink } from "../../server/ingest/pipeline-worker.ts";
import type { PipelineSink } from "../../server/ingest/pipeline-worker.ts";
import type { IngestStore } from "../../server/ingest/store.ts";
import { documentIdFor } from "../../src/git/sync.ts";
import type { GitSourceDocument, GitSyncReport } from "../../src/git/sync.ts";
import { makeIngestInput } from "./helpers.ts";

const git = (cwd: string, args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" });

const commitAll = (repoDir: string, message: string): string => {
  git(repoDir, ["add", "-A"]);
  git(repoDir, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "-q",
    "-m",
    message,
  ]);
  return git(repoDir, ["rev-parse", "HEAD"]).trim();
};

const fixtureRepo = async (): Promise<{
  cleanup: () => Promise<void>;
  repoDir: string;
}> => {
  const root = await mkdtemp(path.join(tmpdir(), "git-sync-test-"));
  const repoDir = path.join(root, "repo");
  await mkdir(path.join(repoDir, "docs"), { recursive: true });
  git(repoDir, ["init", "-q", "-b", "main"]);
  await writeFile(
    path.join(repoDir, "docs/runbook.md"),
    "# Runbook\n\nRestart.\n"
  );
  commitAll(repoDir, "initial");
  return {
    cleanup: () => rm(root, { force: true, recursive: true }),
    repoDir,
  };
};

const recordingSink = (): PipelineSink & { tombstoned: string[] } => {
  const tombstoned: string[] = [];
  return {
    processDocumentVersion: () => Promise.resolve({ chunks: 0, status: "ok" }),
    tombstoneDocument: (documentId) => {
      tombstoned.push(documentId);
      return Promise.resolve();
    },
    tombstoned,
  };
};

const document = (
  overrides: Partial<GitSourceDocument> = {}
): GitSourceDocument => ({
  blobHash: "a".repeat(40),
  commitSha: "b".repeat(40),
  contentHash: "c".repeat(64),
  contentKind: "markdown",
  documentId: "doc-1",
  externalId: "docs/runbook.md",
  firstCommitSha: "b".repeat(40),
  language: "markdown",
  lineRange: { end: 2, start: 1 },
  namespace: "homelab-docs",
  path: "docs/runbook.md",
  previousBlobHash: null,
  previousContentHash: null,
  ref: "main",
  renamedFrom: null,
  repositoryUrl: "https://github.com/gwkline/homelab",
  source: "git",
  text: "# Runbook\n\nRestart.\n",
  title: "runbook.md",
  url: "https://github.com/gwkline/homelab/blob/bbb/docs/runbook.md",
  version: 1,
  ...overrides,
});

const report = (overrides: Partial<GitSyncReport> = {}): GitSyncReport => ({
  added: 0,
  commitSha: "b".repeat(40),
  deleted: 0,
  excluded: 0,
  modified: 0,
  ops: [],
  renamed: 0,
  scanned: 0,
  skippedBinary: 0,
  skippedEmpty: 0,
  skippedSecret: 0,
  skippedTooLarge: 0,
  sourceKey: "git-test",
  unchanged: 0,
  ...overrides,
});

const firstClaimedJob = async (store: IngestStore) => {
  const [job] = await store.claim({ limit: 5, workerId: "git-sync-test" });
  assert.ok(job, "a document-version job was queued");
  return job;
};

const registeredStore = async () => {
  const store = createMemoryIngestStore();
  const { job } = await store.enqueueIngest(makeIngestInput());
  const workerId = "register-source";
  await store.claim({ limit: 1, workerId });
  await store.complete(workerId, job.jobId, {
    chunksIngested: 0,
    documentsIngested: 0,
  });
  return store;
};

it("unknown manifest keys load empty and saved manifests round-trip per key", async () => {
  const manifests = createMemoryManifestStore();
  assert.deepEqual(await manifests.loadManifest("git-missing"), {
    commitSha: null,
    entries: {},
    sourceKey: "git-missing",
  });
  const saved = {
    commitSha: "a".repeat(40),
    entries: {},
    sourceKey: "git-missing",
  };
  await manifests.saveManifest(saved);
  assert.deepEqual(await manifests.loadManifest("git-missing"), saved);
  assert.equal(manifests.manifests.get("git-missing"), saved);
});

it("a source without a repository URL fails before any git work", async () => {
  for (const repositoryUrl of [null, "", "   "]) {
    let calls = 0;
    await assert.rejects(
      syncGitSourceDocuments({
        config: { namespace: "homelab-docs", ref: "main", repositoryUrl },
        gitSync: () => {
          calls += 1;
          return Promise.resolve(report());
        },
        manifests: createMemoryManifestStore(),
        sink: recordingSink(),
        sourceId: "homelab-docs",
        store: createMemoryIngestStore(),
      }),
      /no repository URL to sync/u,
      String(repositoryUrl)
    );
    assert.equal(calls, 0);
  }
});

it("injected sync bridges documents onto the queue and tombstones onto the sink", async () => {
  const manifests = createMemoryManifestStore();
  const sink = recordingSink();
  const store = await registeredStore();
  const seen: { config: unknown; manifest: unknown }[] = [];

  const result = await syncGitSourceDocuments({
    config: {
      namespace: "homelab-docs",
      ref: "main",
      repositoryUrl: "https://github.com/gwkline/homelab",
    },
    gitSync: async (gitSourceStore, config) => {
      seen.push({
        config,
        manifest: await Effect.runPromise(
          gitSourceStore.loadManifest("git-test")
        ),
      });
      await Effect.runPromise(gitSourceStore.upsertDocument(document()));
      await Effect.runPromise(
        gitSourceStore.tombstoneDocument({
          blobHash: "d".repeat(40),
          contentHash: "e".repeat(64),
          documentId: "doc-old",
          externalId: "docs/old.md",
          namespace: "homelab-docs",
          renamedTo: null,
          tombstoneCommitSha: "f".repeat(40),
          version: 1,
        })
      );
      await Effect.runPromise(
        gitSourceStore.saveManifest({
          commitSha: "b".repeat(40),
          entries: {},
          sourceKey: "git-test",
        })
      );
      return report({ added: 1, deleted: 1 });
    },
    manifests,
    sink,
    sourceId: "homelab-docs",
    store,
  });

  assert.deepEqual(seen, [
    {
      config: {
        namespace: "homelab-docs",
        ref: "main",
        repositoryUrl: "https://github.com/gwkline/homelab",
      },
      manifest: { commitSha: null, entries: {}, sourceKey: "git-test" },
    },
  ]);
  assert.equal(result.added, 1);
  assert.equal(result.deleted, 1);
  assert.deepEqual(sink.tombstoned, ["doc-old"]);
  assert.equal(manifests.manifests.get("git-test")?.commitSha, "b".repeat(40));

  const child = await firstClaimedJob(store);
  assert.equal(child.kind, "document-version");
  if (child.payload.kind !== "document-version") {
    assert.fail(`expected a document-version job, got ${child.kind}`);
  }
  assert.equal(child.payload.documentVersion.documentId, "doc-1");
  assert.equal(child.payload.documentVersion.externalId, "docs/runbook.md");
  assert.equal(child.payload.documentVersion.namespace, "homelab-docs");
  assert.equal(child.payload.documentVersion.source, "git");
  assert.equal(
    child.payload.documentVersion.content,
    "# Runbook\n\nRestart.\n"
  );
});

it("the default sync clones a local repository and follows changes across runs", async ({
  onTestFinished,
}) => {
  const fixture = await fixtureRepo();
  onTestFinished(fixture.cleanup);
  const manifests = createMemoryManifestStore();
  const sink = recordingSink();
  const store = await registeredStore();
  const config = {
    namespace: "homelab-docs",
    ref: "main",
    repositoryUrl: fixture.repoDir,
  };
  const run = () =>
    syncGitSourceDocuments({
      config,
      manifests,
      sink,
      sourceId: "homelab-docs",
      store,
    });

  const first = await run();
  assert.equal(first.added, 1);
  assert.equal(first.scanned, 1);
  assert.equal(first.excluded, 0);
  const manifest = manifests.manifests.get(first.sourceKey);
  assert.ok(manifest, "the sync saved its manifest");
  assert.equal(
    manifest.commitSha,
    git(fixture.repoDir, ["rev-parse", "HEAD"]).trim()
  );
  const entry = manifest.entries["docs/runbook.md"];
  assert.ok(entry, "the tracked path is in the manifest");
  assert.equal(entry.version, 1);

  const firstJob = await firstClaimedJob(store);
  if (firstJob.payload.kind !== "document-version") {
    assert.fail(`expected a document-version job, got ${firstJob.kind}`);
  }
  assert.equal(
    firstJob.payload.documentVersion.documentId,
    documentIdFor("homelab-docs", "docs/runbook.md")
  );
  assert.equal(
    firstJob.payload.documentVersion.content,
    "# Runbook\n\nRestart.\n"
  );

  await writeFile(
    path.join(fixture.repoDir, "docs/runbook.md"),
    "# Runbook\n\nRestart the primary.\n"
  );
  commitAll(fixture.repoDir, "edit");
  const second = await run();
  assert.equal(second.modified, 1);
  assert.equal(second.added, 0);
  assert.equal(
    manifests.manifests.get(second.sourceKey)?.entries["docs/runbook.md"]
      ?.version,
    2
  );
  const secondJob = await firstClaimedJob(store);
  if (secondJob.payload.kind !== "document-version") {
    assert.fail(`expected a document-version job, got ${secondJob.kind}`);
  }
  assert.equal(
    secondJob.payload.documentVersion.content,
    "# Runbook\n\nRestart the primary.\n"
  );
  assert.match(secondJob.payload.documentVersion.versionId, /-v2$/u);

  await rm(path.join(fixture.repoDir, "docs/runbook.md"));
  commitAll(fixture.repoDir, "delete");
  const third = await run();
  assert.equal(third.deleted, 1);
  assert.equal(
    manifests.manifests.get(third.sourceKey)?.entries["docs/runbook.md"],
    undefined
  );
  assert.deepEqual(sink.tombstoned, [
    documentIdFor("homelab-docs", "docs/runbook.md"),
  ]);
});

it("fresh-manifest replay through the adapter tombstones orphan docs and spares non-git docs", async ({
  onTestFinished,
}) => {
  const fixture = await fixtureRepo();
  onTestFinished(fixture.cleanup);
  await writeFile(
    path.join(fixture.repoDir, "docs/legacy.md"),
    "# Legacy\n\nOld guide.\n"
  );
  commitAll(fixture.repoDir, "add legacy");

  const manifests = createMemoryManifestStore();
  const sink = createMemoryPipelineSink();
  const store = await registeredStore();
  const config = {
    namespace: "homelab-docs",
    ref: "main",
    repositoryUrl: fixture.repoDir,
  };
  const drainToSink = async (): Promise<void> => {
    const jobs = await store.claim({ limit: 20, workerId: "replay-test" });
    for (const job of jobs) {
      if (job.payload.kind !== "document-version") {
        continue;
      }
      const dv = job.payload.documentVersion;
      await sink.processDocumentVersion({
        content: dv.content,
        documentId: dv.documentId,
        externalId: dv.externalId,
        format: "markdown",
        namespace: dv.namespace,
        source: dv.source,
        title: dv.title ?? null,
        url: dv.url ?? null,
        versionId: dv.versionId,
      });
    }
  };

  // Seed a non-git document and an inline upload (url: null) in the same namespace to verify neither is tombstoned.
  await sink.processDocumentVersion({
    content: "External doc body.",
    documentId: "url-doc-1",
    externalId: "https://example.invalid/doc",
    format: "text",
    namespace: "homelab-docs",
    source: "url",
    title: "External",
    url: "https://example.invalid/doc",
    versionId: "url-doc-1-v1",
  });
  await sink.processDocumentVersion({
    content: "Inline uploaded body.",
    documentId: "inline-doc-1",
    externalId: "docs/inline-upload.md",
    format: "markdown",
    namespace: "homelab-docs",
    source: "git",
    title: "Inline",
    url: null,
    versionId: "inline-doc-1-v1",
  });

  const first = await syncGitSourceDocuments({
    config,
    manifests,
    sink,
    sourceId: "homelab-docs",
    store,
  });
  assert.equal(first.added, 2);
  await drainToSink();

  // Delete docs/legacy.md and wipe the manifest row (the model-switch replay recipe).
  await rm(path.join(fixture.repoDir, "docs/legacy.md"));
  commitAll(fixture.repoDir, "remove legacy");
  manifests.manifests.delete(first.sourceKey);

  const replay = await syncGitSourceDocuments({
    config,
    manifests,
    sink,
    sourceId: "homelab-docs",
    store,
  });
  assert.equal(replay.added, 1);
  assert.equal(replay.deleted, 1);
  assert.deepEqual(sink.tombstoned, [
    documentIdFor("homelab-docs", "docs/legacy.md"),
  ]);
  await drainToSink();

  // A second fresh-manifest replay finds no remaining orphans.
  manifests.manifests.delete(first.sourceKey);
  const secondReplay = await syncGitSourceDocuments({
    config,
    manifests,
    sink,
    sourceId: "homelab-docs",
    store,
  });
  assert.equal(secondReplay.added, 1);
  assert.equal(secondReplay.deleted, 0);
  assert.deepEqual(sink.tombstoned, [
    documentIdFor("homelab-docs", "docs/legacy.md"),
  ]);
});

it("fresh-manifest replay preserves `this` binding on class-based PipelineSink implementations", async ({
  onTestFinished,
}) => {
  const fixture = await fixtureRepo();
  onTestFinished(fixture.cleanup);

  class ClassSink implements PipelineSink {
    private readonly live: readonly string[];
    private processed = 0;
    readonly tombstoned: string[] = [];

    constructor(live: readonly string[]) {
      this.live = live;
    }

    listLiveDocuments(): Promise<readonly string[]> {
      return Promise.resolve(this.live);
    }

    processDocumentVersion(): Promise<{ chunks: number; status: "ok" }> {
      this.processed += 1;
      return Promise.resolve({ chunks: this.processed, status: "ok" });
    }

    tombstoneDocument(documentId: string): Promise<void> {
      this.tombstoned.push(documentId);
      return Promise.resolve();
    }
  }

  const sink = new ClassSink(["docs/runbook.md", "docs/orphan.md"]);
  const result = await syncGitSourceDocuments({
    config: {
      namespace: "homelab-docs",
      ref: "main",
      repositoryUrl: fixture.repoDir,
    },
    manifests: createMemoryManifestStore(),
    sink,
    sourceId: "homelab-docs",
    store: await registeredStore(),
  });
  assert.equal(result.added, 1);
  assert.equal(result.deleted, 1);
  assert.deepEqual(sink.tombstoned, [
    documentIdFor("homelab-docs", "docs/orphan.md"),
  ]);
});

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";

import {
  listPublishableFiles,
  publishTree,
} from "../../server/ingest/publish-tree.ts";

it("lists markdown and skips cache, git, and tooling", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "publish-tree-"));
  try {
    await mkdir(path.join(root, "notes"), { recursive: true });
    await mkdir(path.join(root, ".cache"), { recursive: true });
    await mkdir(path.join(root, "tools"), { recursive: true });
    await writeFile(path.join(root, "notes", "today.md"), "# Today\n");
    await writeFile(path.join(root, ".cache", "publish-state.json"), "{}\n");
    await writeFile(path.join(root, "tools", "kb_ingest.py"), "print(1)\n");
    await writeFile(path.join(root, "skip.bin"), "nope");
    const listed = await listPublishableFiles(root);
    assert.deepEqual(listed.files, ["notes/today.md"]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("publishes each file and then posts inventory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "publish-tree-"));
  const calls: string[] = [];
  try {
    await writeFile(path.join(root, "readme.md"), "# Readme\n");
    const summary = await publishTree(
      {
        baseUrl: "http://ingest.test",
        fetcher: async (input, init) => {
          const url = new URL(String(input));
          calls.push(url.pathname);
          const body = JSON.parse(String(init?.body)) as {
            externalIds?: string[];
          };
          if (url.pathname === "/v1/ingest/inventory") {
            assert.deepEqual(body.externalIds, ["readme.md"]);
            return Response.json({ kept: 1, tombstoned: 0 });
          }
          return Response.json({ ok: true });
        },
        token: "token-token",
      },
      { namespace: "personal", root, sourceId: "personal" }
    );
    assert.equal(summary.ok, true);
    assert.deepEqual(calls, ["/v1/ingest/version", "/v1/ingest/inventory"]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("does not post inventory when a publish fails", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "publish-tree-"));
  const calls: string[] = [];
  try {
    await writeFile(path.join(root, "readme.md"), "# Readme\n");
    const summary = await publishTree(
      {
        baseUrl: "http://ingest.test",
        fetcher: async (input) => {
          calls.push(new URL(String(input)).pathname);
          return new Response("no", { status: 500 });
        },
        token: "token-token",
      },
      { namespace: "personal", root, sourceId: "personal" }
    );
    assert.equal(summary.ok, false);
    assert.deepEqual(calls, ["/v1/ingest/version"]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

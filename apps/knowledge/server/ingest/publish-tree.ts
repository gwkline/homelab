import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { isKnowledgeExcludedPath } from "./exclude-path.ts";
import { DEFAULT_MAX_CONTENT_BYTES } from "./pipeline-worker.ts";

const SKIP_DIRECTORIES = new Set([".cache", ".git", "__pycache__"]);
const PUBLISHABLE_EXTENSION = /\.(?:md|txt)$/iu;

export interface PublishTreeClient {
  readonly baseUrl: string;
  readonly fetcher?: typeof fetch;
  readonly token: string;
}

export interface PublishTreeOptions {
  readonly namespace: string;
  readonly root: string;
  readonly sourceId: string;
}

export interface PublishTreeSummary {
  readonly failed: number;
  readonly inventory: { kept: number; tombstoned: number } | null;
  readonly ok: boolean;
  readonly published: number;
  readonly skipped: number;
}

const requestJson = async (
  client: PublishTreeClient,
  pathname: string,
  body: unknown
): Promise<unknown> => {
  const fetcher = client.fetcher ?? fetch;
  const response = await fetcher(new URL(pathname, client.baseUrl), {
    body: JSON.stringify(body),
    headers: {
      authorization: `Bearer ${client.token}`,
      "content-type": "application/json",
    },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`ingest ${pathname} failed with ${response.status}`);
  }
  return response.json();
};

const walk = async (
  root: string,
  relative = ""
): Promise<{ files: string[]; skipped: number }> => {
  const directory = relative === "" ? root : path.join(root, relative);
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  let skipped = 0;
  for (const entry of entries) {
    const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name) || isKnowledgeExcludedPath(child)) {
        skipped += 1;
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- directory walk is sequential
      const nested = await walk(root, child);
      files.push(...nested.files);
      skipped += nested.skipped;
      continue;
    }
    if (!entry.isFile()) {
      skipped += 1;
      continue;
    }
    if (isKnowledgeExcludedPath(child) || !PUBLISHABLE_EXTENSION.test(child)) {
      skipped += 1;
      continue;
    }
    files.push(child);
  }
  return { files, skipped };
};

export const listPublishableFiles = async (
  root: string
): Promise<{ files: string[]; skipped: number }> => {
  const info = await stat(root);
  if (!info.isDirectory()) {
    throw new Error("publish root is not a directory");
  }
  const listed = await walk(root);
  return {
    files: listed.files.toSorted((left, right) => left.localeCompare(right)),
    skipped: listed.skipped,
  };
};

export const publishTree = async (
  client: PublishTreeClient,
  options: PublishTreeOptions
): Promise<PublishTreeSummary> => {
  const listed = await listPublishableFiles(options.root);
  let published = 0;
  let failed = 0;
  const externalIds: string[] = [];
  for (const externalId of listed.files) {
    // oxlint-disable-next-line no-await-in-loop -- ingest accepts one version at a time
    const content = await readFile(
      path.join(options.root, externalId),
      "utf-8"
    );
    if (content.trim() === "") {
      continue;
    }
    if (Buffer.byteLength(content, "utf-8") > DEFAULT_MAX_CONTENT_BYTES) {
      failed += 1;
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- ingest accepts one version at a time
      await requestJson(client, "/v1/ingest/version", {
        content,
        externalId,
        namespace: options.namespace,
        sourceId: options.sourceId,
      });
      published += 1;
      externalIds.push(externalId);
    } catch {
      failed += 1;
    }
  }
  if (failed > 0) {
    return {
      failed,
      inventory: null,
      ok: false,
      published,
      skipped: listed.skipped,
    };
  }
  const inventory = (await requestJson(client, "/v1/ingest/inventory", {
    externalIds,
    namespace: options.namespace,
    sourceId: options.sourceId,
  })) as { kept: number; tombstoned: number };
  return {
    failed,
    inventory,
    ok: true,
    published,
    skipped: listed.skipped,
  };
};

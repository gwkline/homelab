/**
 * Personal backlog: documents from anywhere, queued as `document-version`
 * jobs in the `personal` namespace. The corpus identity is prefixed with the
 * source id so two sources may use the same name, and labelled `file` so
 * deleting the source tombstones its documents.
 */

import { createHash } from "node:crypto";
import path from "node:path";

import { firstMarkdownHeading } from "../../src/chunk/layout.ts";
import { classifyContent } from "../../src/git/sync.ts";
import { PERSONAL_NAMESPACE } from "./queue.ts";
import type { BacklogItem, EnqueueResult, IngestStore } from "./store.ts";

export const BACKLOG_SOURCE_LABEL = "file";

export interface BacklogSubmission {
  readonly content: string;
  readonly externalId: string;
  readonly sourceId: string;
}

const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf-8").digest("hex");

const corpusExternalId = (sourceId: string, externalId: string): string =>
  `${sourceId}/${externalId}`;

/** The newest queued submission of one corpus document. */
export const latestBacklogItem = async (
  store: IngestStore,
  sourceId: string,
  externalId: string
): Promise<BacklogItem | undefined> => {
  const [latest] = await store.listBacklog({
    externalId,
    limit: 1,
    sourceId,
  });
  return latest;
};

/**
 * Queues a submission. Content equal to the item's newest job is that job,
 * unless it died, which makes resubmitting the manual retry. Anything else is
 * a new version, including a return to earlier content, so the version id
 * carries the job it replaces.
 */
export const submitBacklogItem = async (
  store: IngestStore,
  submission: BacklogSubmission
): Promise<EnqueueResult> => {
  const { content, externalId, sourceId } = submission;
  const corpusId = corpusExternalId(sourceId, externalId);
  const contentHash = sha256Hex(content);
  const latest = await latestBacklogItem(store, sourceId, corpusId);
  if (latest?.contentHash === contentHash && latest.status !== "dead") {
    const job = await store.getJob(latest.jobId);
    if (job !== null) {
      return { duplicate: true, job };
    }
  }
  // Its own prefix: a Git path or URL item in `personal` may spell `corpusId`,
  // and both of those derivations hash it.
  const documentId = `backlog_${sha256Hex(
    `${PERSONAL_NAMESPACE}|${BACKLOG_SOURCE_LABEL}|${corpusId}`
  ).slice(0, 40)}`;
  const replaces =
    latest === undefined ? "" : `-after-${sha256Hex(latest.jobId).slice(0, 8)}`;
  return await store.enqueueDocumentVersion(
    {
      content,
      documentId,
      externalId: corpusId,
      format: classifyContent(externalId).contentKind,
      namespace: PERSONAL_NAMESPACE,
      provenance: { contentHash, path: externalId },
      source: BACKLOG_SOURCE_LABEL,
      title: firstMarkdownHeading(content) ?? path.basename(externalId),
      url: null,
      versionId: `${documentId}-c${contentHash.slice(0, 12)}${replaces}`,
    },
    sourceId
  );
};

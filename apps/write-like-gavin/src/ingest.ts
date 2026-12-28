// @effect-diagnostics asyncFunction:off -- ingestion CLI filesystem and HTTP adapters
import { createHash } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import nodePath from "node:path";

import { Data, Effect, Schema } from "effect";

import type { KnowledgeConfig } from "./config.ts";
import type {
  IngestVersionRequest,
  KnowledgeOperations,
} from "./knowledge-client.ts";

const NonBlank = Schema.NonEmptyString.check(
  Schema.makeFilter((value) => value.trim().length > 0)
);

const RecordSchema = Schema.Struct({
  audience: Schema.optionalKey(Schema.String),
  channel: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)),
  createdAt: Schema.optionalKey(Schema.String),
  id: NonBlank,
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  text: NonBlank,
  title: Schema.optionalKey(Schema.String),
});
type StyleRecord = typeof RecordSchema.Type;

const decodeRecord = Schema.decodeUnknownSync(RecordSchema);

const jsonlRecords = (input: string): StyleRecord[] =>
  input.split(/\r?\n/u).flatMap((line, index) => {
    if (!line.trim()) {
      return [];
    }
    try {
      return [decodeRecord(JSON.parse(line))];
    } catch {
      throw new Error(`Invalid style corpus record on line ${index + 1}`);
    }
  });

const directoryRecords = async (
  root: string,
  relative = ""
): Promise<StyleRecord[]> => {
  const entries = await readdir(nodePath.join(root, relative), {
    withFileTypes: true,
  });
  const records: StyleRecord[] = [];
  for (const entry of entries.toSorted((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    const file = nodePath.join(relative, entry.name);
    if (entry.isDirectory()) {
      // oxlint-disable-next-line no-await-in-loop -- cap filesystem fan-out during traversal
      records.push(...(await directoryRecords(root, file)));
    } else if (entry.isFile() && /\.(?:md|txt)$/iu.test(entry.name)) {
      const [topLevel] = file.split(/[\\/]/u);
      const channel =
        relative && topLevel && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(topLevel)
          ? topLevel
          : "writing";
      // oxlint-disable-next-line no-await-in-loop -- cap filesystem fan-out during traversal
      const body = await readFile(nodePath.join(root, file), "utf-8");
      if (body.trim()) {
        records.push({
          channel,
          id: file.split(/[\\/]/u).join("/"),
          text: body,
          title: nodePath.basename(file, nodePath.extname(file)),
        });
      }
    }
  }
  return records;
};

export const readCorpus = async (path: string): Promise<StyleRecord[]> => {
  const info = await lstat(path);
  if (info.isDirectory()) {
    return await directoryRecords(path);
  }
  if (info.isFile()) {
    return jsonlRecords(await readFile(path, "utf-8"));
  }
  throw new Error("Corpus must be a JSONL file or directory");
};

export const sourceIdFor = (namespace: string): string =>
  `write-like-gavin:${namespace}`;

export const ingestRequest = (
  namespace: string,
  record: StyleRecord
): IngestVersionRequest => {
  const key = createHash("sha256").update(record.id).digest("hex");
  return {
    content: record.text,
    externalId: `${record.channel}/${key}.md`,
    namespace,
    sourceId: sourceIdFor(namespace),
  };
};

class IngestCorpusError extends Data.TaggedError("IngestCorpusError")<{
  readonly message: string;
}> {}

export const ingestCorpus = Effect.fnUntraced(function* ingestCorpus(
  config: KnowledgeConfig,
  knowledge: Pick<KnowledgeOperations, "ingest">,
  records: StyleRecord[]
) {
  const requests = records.map((record) =>
    ingestRequest(config.namespace, record)
  );
  if (
    new Set(requests.map((request) => request.externalId)).size !==
    requests.length
  ) {
    return yield* new IngestCorpusError({
      message: "Duplicate style corpus identity",
    });
  }
  let duplicate = 0;
  const jobIds: string[] = [];
  for (const request of requests) {
    const job = yield* knowledge.ingest(request);
    if (
      job.namespace !== request.namespace ||
      job.sourceId !== request.sourceId
    ) {
      return yield* new IngestCorpusError({
        message: "Knowledge returned a job for a different corpus or source",
      });
    }
    duplicate += Number(job.duplicate === true);
    jobIds.push(job.jobId);
  }
  return {
    duplicate,
    enqueued: jobIds.length - duplicate,
    jobIds,
    total: jobIds.length,
  };
});

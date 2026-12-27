/**
 * The manual path into the personal backlog: `knowledge backlog add` posts
 * files to the same route an agent uses, and `list` shows each item's state.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

const USAGE = `Usage:
  knowledge backlog add --source <id> <file...>
  knowledge backlog list [--status pending|running|succeeded|retryable|dead]
Environment: KNOWLEDGE_INGEST_BASE_URL, and KNOWLEDGE_INGEST_TOKEN or KNOWLEDGE_INGEST_TOKEN_FILE`;

/** A relative path keeps its folders; one outside the cwd keeps its name. */
export const backlogExternalId = (file: string): string => {
  const relative = path.relative(process.cwd(), path.resolve(file));
  return relative === ".." || relative.startsWith(`..${path.sep}`)
    ? path.basename(relative)
    : relative;
};

interface CliIo {
  readonly fetch: typeof fetch;
  readonly print: (line: string) => void;
}

const PROCESS_IO: CliIo = { fetch, print: (line) => console.log(line) };

const readToken = async (
  env: Record<string, string | undefined>
): Promise<string> => {
  const inline = env["KNOWLEDGE_INGEST_TOKEN"]?.trim();
  const file = env["KNOWLEDGE_INGEST_TOKEN_FILE"];
  if (inline || !file) {
    return inline ?? "";
  }
  const contents = await readFile(file, "utf-8");
  return contents.trim();
};

export const runBacklogCli = async (
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: CliIo = PROCESS_IO
): Promise<number> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: { source: { type: "string" }, status: { type: "string" } },
  });
  const [command, ...files] = positionals;
  const baseUrl = env["KNOWLEDGE_INGEST_BASE_URL"]?.replace(/\/+$/u, "");
  const token = await readToken(env);
  const adding =
    command === "add" && values.source !== undefined && files.length > 0;
  if (!baseUrl || !token || !(adding || command === "list")) {
    io.print(USAGE);
    return 1;
  }
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  if (command === "list") {
    const query = values.status
      ? `?status=${encodeURIComponent(values.status)}`
      : "";
    const response = await io.fetch(`${baseUrl}/v1/backlog${query}`, {
      headers,
    });
    io.print(await response.text());
    return response.ok ? 0 : 1;
  }
  const names = files.map(backlogExternalId);
  const clash = names.find((name, index) => names.indexOf(name) !== index);
  if (clash !== undefined) {
    io.print(`two files would both be "${clash}"; run from a shared parent`);
    return 1;
  }
  let failed = 0;
  // One file at a time, so a large drop neither floods ingest nor reorders.
  /* oxlint-disable no-await-in-loop */
  for (const file of files) {
    const externalId = backlogExternalId(file);
    try {
      const response = await io.fetch(`${baseUrl}/v1/backlog`, {
        body: JSON.stringify({
          content: await readFile(file, "utf-8"),
          externalId,
          sourceId: values.source,
        }),
        headers,
        method: "POST",
      });
      io.print(`${externalId}: ${response.status} ${await response.text()}`);
      failed += response.ok ? 0 : 1;
    } catch (error) {
      io.print(
        `${externalId}: ${error instanceof Error ? error.message : String(error)}`
      );
      failed += 1;
    }
  }
  /* oxlint-enable no-await-in-loop */
  return failed === 0 ? 0 : 1;
};

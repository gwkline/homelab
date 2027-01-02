import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { writeImessageCorpus } from "./ingest/imessage-extract.ts";
import { publishTree } from "./ingest/publish-tree.ts";

const required = (name: string): string => {
  const value = process.env[name]?.trim() ?? "";
  if (value === "") {
    throw new Error(`${name} is required`);
  }
  return value;
};

const exists = async (target: string): Promise<boolean> => {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
};

const main = async (): Promise<void> => {
  const root = required("KNOWLEDGE_PUBLISH_ROOT");
  const corpus = path.join(root, "corpus");
  const database = path.join(root, "raw", "imessage", "chat.db");
  if (!(await exists(corpus))) {
    throw new Error(`personal corpus directory is missing: ${corpus}`);
  }
  if (await exists(database)) {
    const days = await writeImessageCorpus(database, corpus);
    console.log(JSON.stringify({ extractedImessageDays: days }));
  } else {
    console.log(
      JSON.stringify({ extractedImessageDays: 0, imessage: "absent" })
    );
  }
  if ((process.env.EXECUTOR_MCP_URL ?? "").trim() === "") {
    // deploy/executor is not deployed, so Gmail extraction stays off until
    // that gateway and a token are present. Seeded email markdown still publishes.
    console.log(JSON.stringify({ gmail: "skipped", reason: "executor unset" }));
  }
  const tokenFile = await readFile(
    required("KNOWLEDGE_INGEST_TOKEN_FILE"),
    "utf-8"
  );
  const token = tokenFile.trim();
  const summary = await publishTree(
    {
      baseUrl: required("KNOWLEDGE_INGEST_BASE_URL"),
      token,
    },
    {
      namespace: process.env.KNOWLEDGE_PUBLISH_NAMESPACE?.trim() || "personal",
      root: corpus,
      sourceId: process.env.KNOWLEDGE_PUBLISH_SOURCE_ID?.trim() || "personal",
    }
  );
  console.log(JSON.stringify(summary));
  if (!summary.ok) {
    process.exitCode = 1;
  }
};

await main();

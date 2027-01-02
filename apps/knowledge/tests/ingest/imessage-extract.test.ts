import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";

import {
  extractStreamText,
  writeImessageCorpus,
} from "../../server/ingest/imessage-extract.ts";

it("reads streamtyped attributed bodies", () => {
  const blob = Buffer.from("streamtyped\u0000hello there", "utf-8");
  assert.equal(extractStreamText(blob), "hello there");
});

it("writes one markdown file per iMessage day", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "imessage-extract-"));
  try {
    const database = path.join(root, "chat.db");
    execFileSync("sqlite3", [
      database,
      `CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, date INTEGER, handle_id INTEGER);
       CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT);
       CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
       CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
       INSERT INTO handle VALUES (1, '+15555550100');
       INSERT INTO chat VALUES (1, '+15555550100', 'Sam');
       INSERT INTO message VALUES (1, 'running late', NULL, 1, 0, 1);
       INSERT INTO chat_message_join VALUES (1, 1);`,
    ]);
    const days = await writeImessageCorpus(database, path.join(root, "corpus"));
    assert.equal(days, 1);
    const markdown = await readFile(
      path.join(root, "corpus", "imessage", "2001", "2001-01-01.md"),
      "utf-8"
    );
    assert.match(markdown, /running late/u);
    assert.match(markdown, /\*\*me\*\*/u);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

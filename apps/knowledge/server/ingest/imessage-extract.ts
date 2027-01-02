import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Apple's Core Data epoch is 2001-01-01 UTC. Modern Messages stores most
// bodies in attributedBody, not message.text.
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

export interface ImessageRow {
  readonly chat: string;
  readonly dateNs: number;
  readonly fromMe: boolean;
  readonly text: string;
}

const SKIP_PREFIXES = [
  "streamtyped",
  "NS",
  "NSMutable",
  "__kIM",
  "DDScanner",
  "bplist",
];

export const extractStreamText = (
  attributedBody: Buffer | null
): string | null => {
  if (attributedBody === null || attributedBody.length === 0) {
    return null;
  }
  const matches =
    attributedBody.toString("latin1").match(/[\u0020-\u007E]{3,}/gu) ?? [];
  const candidates: string[] = [];
  for (const match of matches) {
    if (SKIP_PREFIXES.some((prefix) => match.startsWith(prefix))) {
      continue;
    }
    if (!match.startsWith("__") && match.length >= 2) {
      candidates.push(match);
    }
  }
  return candidates.length === 0 ? null : candidates.join(" ").slice(0, 1000);
};

const dayStamp = (dateNs: number): string => {
  const millis = APPLE_EPOCH_MS + Math.trunc(dateNs / 1_000_000);
  return new Date(millis).toISOString().slice(0, 10);
};

export const renderImessageDay = (
  day: string,
  rows: readonly ImessageRow[]
): string => {
  const lines = [`# iMessage ${day}`, ""];
  for (const row of rows) {
    const who = row.fromMe ? "me" : row.chat;
    lines.push(`- **${who}**: ${row.text}`);
  }
  lines.push("");
  return lines.join("\n");
};

interface SqliteMessage {
  readonly attributedBody: string | null;
  readonly chat: string | null;
  readonly date: number;
  readonly is_from_me: number;
  readonly text: string | null;
}

export const readImessageRows = async (
  databasePath: string
): Promise<ImessageRow[]> => {
  const { stdout } = await execFileAsync(
    "sqlite3",
    [
      "-readonly",
      "-json",
      databasePath,
      `SELECT m.text AS text,
              hex(m.attributedBody) AS attributedBody,
              m.is_from_me AS is_from_me,
              m.date AS date,
              COALESCE(c.display_name, c.chat_identifier, h.id, 'unknown') AS chat
         FROM message m
         JOIN chat_message_join cmj ON m.ROWID = cmj.message_id
         JOIN chat c ON cmj.chat_id = c.ROWID
         LEFT JOIN handle h ON m.handle_id = h.ROWID
        WHERE m.text IS NOT NULL OR m.attributedBody IS NOT NULL
        ORDER BY m.date`,
    ],
    { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 }
  );
  if (stdout.trim() === "") {
    return [];
  }
  const decoded = JSON.parse(stdout) as SqliteMessage[];
  const rows: ImessageRow[] = [];
  for (const row of decoded) {
    const blob =
      row.attributedBody === null || row.attributedBody === ""
        ? null
        : Buffer.from(row.attributedBody, "hex");
    const text = (row.text ?? extractStreamText(blob) ?? "").trim();
    if (text === "") {
      continue;
    }
    rows.push({
      chat: row.chat ?? "unknown",
      dateNs: row.date,
      fromMe: row.is_from_me === 1,
      text,
    });
  }
  return rows;
};

export const writeImessageCorpus = async (
  databasePath: string,
  corpusRoot: string
): Promise<number> => {
  const rows = await readImessageRows(databasePath);
  const byDay = new Map<string, ImessageRow[]>();
  for (const row of rows) {
    const day = dayStamp(row.dateNs);
    const bucket = byDay.get(day) ?? [];
    bucket.push(row);
    byDay.set(day, bucket);
  }
  for (const [day, dayRows] of byDay) {
    const directory = path.join(corpusRoot, "imessage", day.slice(0, 4));
    // oxlint-disable-next-line no-await-in-loop -- one day file at a time
    await mkdir(directory, { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one day file at a time
    await writeFile(
      path.join(directory, `${day}.md`),
      renderImessageDay(day, dayRows),
      "utf-8"
    );
  }
  return byDay.size;
};

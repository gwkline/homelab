import { homedir } from "node:os";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Effect, FileSystem, Path } from "effect";
import { Command } from "effect/cli";

import { corpusRoot, pythonSpace, readText, strip } from "./corpus-io.ts";

const sourceRoot = Config.String("PERSONAL_SITE").pipe(
  Config.withDefault("~/git-dev/personal-site/src/content")
);
const frontmatter = new RegExp(
  `^---${pythonSpace}*\\n(.*?)\\n---${pythonSpace}*\\n?`,
  "su"
);
const field = new RegExp(
  `^([\\p{L}\\p{N}_][\\p{L}\\p{N}_-]*):${pythonSpace}*(.*)$`,
  "su"
);

const blogRow = (file: string, kind: "post" | "project", raw: string) => {
  const match = frontmatter.exec(raw);
  const content = [...strip(raw.slice(match?.[0].length ?? 0))];
  if (content.length < 200) {
    return "";
  }
  const fields = new Map<string, string>();
  for (const line of (match?.[1] ?? "").split("\n")) {
    const kv = field.exec(line);
    if (kv?.[1] !== undefined && kv[2] !== undefined) {
      fields.set(
        kv[1],
        strip(kv[2])
          .replaceAll(/^"+|"+$/gu, "")
          .replaceAll(/^'+|'+$/gu, "")
      );
    }
  }
  const row = [
    ["file", file],
    ["kind", kind],
    ["title", fields.get("title") ?? file],
    ["date", fields.get("date") ?? fields.get("publishDate") ?? ""],
    ["content", content.slice(0, 20_000).join("")],
  ];
  // Keep the legacy JSONL separators, without changing spaces inside strings.
  const entries = row.map(
    ([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`
  );
  return `{${entries.join(", ")}}\n`;
};

const compareNames = (left: string, right: string) =>
  Buffer.compare(Buffer.from(left), Buffer.from(right));

const extractBlog = Effect.gen(function* extractBlog() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* sourceRoot;
  const src =
    source === "~" || source.startsWith("~/")
      ? homedir() + source.slice(1)
      : source;
  const root = yield* corpusRoot;
  const directory = path.join(root, "corpus");
  const output = path.join(directory, "blog_raw.jsonl");
  const rows: string[] = [];
  for (const [subdirectory, kind] of [
    ["posts", "post"],
    ["projects", "project"],
  ] as const) {
    const dir = `${src}/${subdirectory}`;
    const names = yield* fs
      .readDirectory(dir)
      .pipe(Effect.orElseSucceed(() => []));
    const visible = names.filter((name) => !name.startsWith("."));
    const files = [
      ...visible.filter((name) => name.endsWith(".md")).toSorted(compareNames),
      ...visible.filter((name) => name.endsWith(".mdx")).toSorted(compareNames),
    ];
    for (const file of files) {
      const raw = yield* readText(`${dir}/${file}`);
      const row = blogRow(file, kind, raw);
      if (row) {
        rows.push(row);
      }
    }
  }
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(output, rows.join(""));
  yield* Console.log(`wrote ${rows.length} docs to ${output}`);
});

const command = Command.make("extract-blog", {}, () => extractBlog).pipe(
  Command.withDescription(
    "Extract local blog and project Markdown to corpus/blog_raw.jsonl."
  )
);

NodeRuntime.runMain(
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer)
  )
);

#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem } from "effect";

import { isMainModule } from "./cli-entry.ts";
import { decodeSnapshot, evaluate, formatReport } from "./longhorn-report.ts";

const main = Effect.gen(function* main() {
  const [file, ...rest] = process.argv.slice(2);
  if (file === undefined || rest.length > 0) {
    yield* Console.error("Usage: longhorn-report <snapshot.json>");
    process.exitCode = 2;
    return;
  }
  const fs = yield* FileSystem.FileSystem;
  const report = evaluate(
    yield* decodeSnapshot(yield* fs.readFileString(file))
  );
  for (const line of formatReport(report)) {
    yield* Console.log(line);
  }
  process.exitCode = report.placeNow === "yes" ? 0 : 1;
});

if (isMainModule(import.meta.url)) {
  NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)));
}

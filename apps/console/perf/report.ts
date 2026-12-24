import { Config, Console, Effect, FileSystem } from "effect";

/** Prints a result and adds it to the GitHub Actions step summary, if any. */
export const record = Effect.fnUntraced(function* record(markdown: string) {
  yield* Console.log(markdown);
  const summaryPath = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(
    Config.withDefault("")
  );
  if (summaryPath !== "") {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(summaryPath, `${markdown}\n`, { flag: "a" });
  }
});

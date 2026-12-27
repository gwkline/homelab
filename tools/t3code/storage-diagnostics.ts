import { lstat, opendir } from "node:fs/promises";
import path from "node:path";

import { Console, Effect } from "effect";

import { AGENT_STATE_DIRS } from "./agent-state.ts";

const MAX_ENTRIES_PER_CATEGORY = 128;
const MAX_DEPTH = 5;
const BUDGET_MS = 250;

interface Root {
  readonly target: string;
  readonly exclude?: readonly string[];
}

const readSample = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    catch: () => "storage sample entry unavailable" as const,
    try: operation,
  });

const sample = Effect.fnUntraced(function* sample(
  roots: readonly Root[],
  deadline: number
) {
  let remaining = MAX_ENTRIES_PER_CATEGORY;
  let bytes = 0n;
  const room = () => remaining > 0 && performance.now() < deadline;
  const visit = (
    target: string,
    depth: number,
    exclude?: readonly string[]
  ): Effect.Effect<void> =>
    Effect.gen(function* visitEntry() {
      if (!room()) {
        return;
      }
      remaining -= 1;
      const entry = yield* readSample(() => lstat(target, { bigint: true }));
      if (entry.isFile()) {
        bytes += entry.blocks * 512n;
      } else if (entry.isDirectory() && depth < MAX_DEPTH && room()) {
        yield* Effect.acquireUseRelease(
          readSample(() => opendir(target, { bufferSize: 1 })),
          (directory) =>
            Effect.gen(function* readDirectory() {
              while (room()) {
                const child = yield* readSample(() => directory.read());
                if (!child) {
                  break;
                }
                if (exclude?.includes(child.name)) {
                  remaining -= 1;
                } else {
                  yield* visit(path.join(target, child.name), depth + 1);
                }
              }
            }),
          (directory) => readSample(() => directory.close()).pipe(Effect.ignore)
        );
      }
    }).pipe(Effect.ignore);
  for (const { target, exclude } of roots) {
    yield* visit(target, 0, exclude);
  }
  return bytes;
});

export const reportStorage = (home: string, scratch: string) =>
  Effect.gen(function* report() {
    const atHome = (entries: readonly string[]) =>
      entries.map((entry) => ({ target: path.join(home, entry) }));
    const groups = [
      ["temp", [{ target: scratch }]],
      [
        "caches",
        atHome([
          ".t3/cache",
          ".t3/tools/playwright",
          ".cache",
          ".npm/_cacache",
        ]),
      ],
      [
        "mirroredAgentState",
        AGENT_STATE_DIRS.map(({ home: entry, excluded }) => ({
          exclude: excluded,
          target: path.join(home, entry),
        })),
      ],
      [
        "logs",
        atHome([
          ".t3/logs",
          ".claude/logs",
          ".claude/debug",
          ".codex/log",
          ".local/share/opencode/log",
        ]),
      ],
      [
        "unknown",
        atHome([
          ".bun",
          ".cargo",
          ".local/share/opencode/repos",
          ".cursor/projects",
        ]),
      ],
    ] as const;
    const deadline = performance.now() + BUDGET_MS;
    const totals = yield* Effect.forEach(
      groups,
      ([category, roots]) =>
        sample(roots, deadline).pipe(
          Effect.map((bytes) => `${category}=${bytes}`)
        ),
      { concurrency: "unbounded" }
    );
    yield* Console.log(`[t3code] sampled disk bytes: ${totals.join(" ")}`);
  }).pipe(
    Effect.timeoutOrElse({
      duration: "500 millis",
      orElse: () => Effect.void,
    })
  );

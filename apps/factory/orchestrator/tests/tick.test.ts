import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Command } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import labels from "../../lib/labels.json" with { type: "json" };
import type { TickEnv } from "../commands.ts";
import { commands } from "../commands.ts";
import { makeLedger, makeMarker } from "../ledger.ts";
import { tick } from "../tick.ts";

const labelsDir = fileURLToPath(new URL("../../lib/", import.meta.url));

it.effect(
  "the initial and updated marker preserve the run identity and audit rows",
  () =>
    Effect.gen(function* markerAudit() {
      const script = makeProcessScript();
      script.results.push(
        {
          command: "gh",
          exitCode: 0,
          stdout: "url#issuecomment-99\n",
          stderr: "",
        },
        { command: "gh", exitCode: 0, stdout: "", stderr: "" },
        {
          command: "gh",
          exitCode: 0,
          stdout: "url#issuecomment-100\n",
          stderr: "",
        }
      );
      yield* Effect.gen(function* markerCommands() {
        const ledger = makeLedger(
          yield* commands({}),
          "gwkline/homelab",
          labels
        );
        const input = {
          issue: "6",
          startedAt: "2026-09-05T00:00:00Z",
          workflow: {
            profile: "code-pr",
            version: "v1",
            image: "ghcr.io/test/worker",
          },
        };
        const manual = makeMarker(ledger, { ...input, requestedBy: "hermes" });
        yield* manual.create();
        yield* manual.update("failed", "boom");
        yield* makeMarker(ledger, input).create();
      }).pipe(Effect.provide(makeProcessFake(script)));
      expect(script.calls[0]?.args.at(-1))
        .toBe(`<!-- factory:run:6:2026-09-05T00:00:00Z -->
## 🏭 Factory Run

| | |
|---|---|
| Status | running |
| Started | 2026-09-05T00:00:00Z |
| Requested by | hermes |
| Profile | code-pr |
| Workflow | code-pr@v1 (ghcr.io/test/worker) |

_Worker dispatched — this comment updates live._`);
      expect(script.calls[1]?.args.slice(0, 5)).toEqual([
        "api",
        "-X",
        "PATCH",
        "repos/gwkline/homelab/issues/comments/99",
        "-F",
      ]);
      expect(script.calls[1]?.args.at(-1)).toMatch(
        /\| Updated \| .+ \|\n\| Requested by \| hermes \|/u
      );
      expect(script.calls[2]?.args.at(-1)).not.toContain("Requested by");
      expect(script.calls[2]?.args.at(-1)).toContain("| Status | running |");
    })
);
type Answer = readonly [Command, stdout?: string, exitCode?: number];
const execute = Effect.fnUntraced(function* execute(
  answers: readonly Answer[],
  env: TickEnv = {}
) {
  const script = makeProcessScript();
  script.results.push(
    ...answers.map(([command, stdout = "", exitCode = 0]) => ({
      command,
      exitCode,
      stdout,
      stderr: "",
    }))
  );
  const dir = mkdtempSync(path.join(tmpdir(), "factory-tick-"));
  try {
    const code = yield* tick({
      env: {
        FACTORY_REPO: "gwkline/homelab",
        FACTORY_RETRY_DELAY: "0",
        ...env,
      },
      knowledge: () => Effect.void,
      libraryFallback: labelsDir,
      tempDir: dir,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(makeProcessFake(script), NodeServices.layer)
      )
    );
    expect(script.results).toEqual([]);
    expect(script.calls.map(({ command }) => command)).toEqual(
      answers.map(([command]) => command)
    );
    return { code, calls: script.calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.effect(
  "auth retries on startup, then reclaims before polling an empty queue",
  () =>
    Effect.gen(function* authRetry() {
      const { calls, code } = yield* execute([
        ["gh", "", 1],
        ["gh"],
        ["gh"],
        ["gh"],
      ]);
      expect(code).toBe(0);
      expect(calls.slice(0, 2).map(({ args }) => args)).toEqual([
        ["auth", "status"],
        ["auth", "status"],
      ]);
      expect(calls[2]?.args[1]).toContain("factory/in-progress");
      expect(calls[3]?.args[1]).toContain("factory/queued");
      expect(calls[3]?.args[3]).toContain("sort_by(.created_at)");
    })
);

it.effect(
  "auth exhaustion exits 1 and a denied repo exits 78 before any process runs",
  () =>
    Effect.gen(function* exitCodes() {
      expect(
        (yield* execute(
          [
            ["gh", "", 1],
            ["gh", "", 1],
          ],
          { FACTORY_RETRY_ATTEMPTS: "2" }
        )).code
      ).toBe(1);
      expect((yield* execute([], { FACTORY_REPO: "owner/denied" })).code).toBe(
        78
      );
      expect((yield* execute([], { FACTORY_REPO: "" })).code).toBe(2);
    })
);

it.effect("reclaim never relabels an issue on an uncertain PR lookup", () =>
  Effect.gen(function* reclaimUncertain() {
    const { code, calls } = yield* execute(
      [
        ["gh", "10\n11\n12"],
        ["gh", "", 1],
        ["gh", "1"],
        ["gh"],
        ["gh", "0"],
        ["gh"],
        ["gh"],
        ["gh"],
        ["gh"],
      ],
      { GH_AUTH_SKIP: "1" }
    );
    expect(code).toBe(0);
    const edits = calls.filter(
      ({ args }) => args[0] === "issue" && args[1] === "edit"
    );
    expect(edits.map(({ args }) => args.slice(2))).toEqual([
      ["11", "-R", "gwkline/homelab", "--remove-label", "factory/in-progress"],
      [
        "12",
        "-R",
        "gwkline/homelab",
        "--remove-label",
        "factory/in-progress",
        "--add-label",
        "factory/queued",
      ],
    ]);
  })
);

it.effect(
  "pinned issue bypasses queue poll and a crash converges only live in-progress labels",
  () =>
    Effect.gen(function* pinnedCrash() {
      const { code, calls } = yield* execute(
        [
          ["gh"],
          ["gh", "factory/queued"],
          ["gh", "title"],
          ["gh", "", 42],
          ["gh", "factory/in-progress"],
          ["gh"],
          ["gh"],
        ],
        { GH_AUTH_SKIP: "1", FACTORY_ISSUE: "27", FACTORY_GH_TIMEOUT: "12" }
      );
      expect(code).toBe(42);
      expect(calls.every(({ timeoutMs }) => timeoutMs === 12_000)).toBe(true);
      expect(calls[1]?.args.slice(1)).toEqual([
        "repos/gwkline/homelab/issues/27",
        "--jq",
        ".labels[].name",
      ]);
      expect(calls[5]?.args).toContain("factory/failed");
      expect(calls[6]?.args.at(-1)).toContain("exit 42");
    })
);

it.effect(
  "profile lookup failure preserves the failed-label transition and exit code",
  () =>
    Effect.gen(function* profileFailure() {
      const { code, calls } = yield* execute(
        [
          ["gh"],
          ["gh", "27"],
          ["gh", "title"],
          ["gh", "[]"],
          ["kubectl", "", 1],
          ["gh"],
          ["gh", "factory/failed"],
        ],
        { GH_AUTH_SKIP: "1", FACTORY_REPO: "gwkline/launchpad" }
      );
      expect(code).toBe(1);
      expect(calls[4]?.timeoutMs).toBe(120_000);
      expect(calls[5]?.args).toContain("factory/failed");
    })
);

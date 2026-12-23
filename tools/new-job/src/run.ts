import { Process } from "@homelab/process/process";
import { Effect } from "effect";

import type { NewJobRequest } from "./args.ts";
import { decodeArgs } from "./args.ts";
import { newJobError } from "./errors.ts";
import type { NewJobError } from "./errors.ts";
import { buildNewJobManifest } from "./manifest.ts";
import { renderManifest } from "./yaml.ts";

export interface NewJobOutcome {
  readonly exitCode: number;
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
}

// A YAML document and a text line both end in one newline on the terminal;
// the report is line-oriented, so drop the renderer's trailing newline before
// splitting and let the printer add it back exactly once.
const lines = (text: string): readonly string[] =>
  (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");

// `--print` only renders; otherwise the manifest travels to `kubectl apply` on
// stdin, the same invocation the old script piped it to, so an apply failure
// keeps kubectl's non-zero exit meaning.
export const runNewJob = (
  request: NewJobRequest
): Effect.Effect<NewJobOutcome, NewJobError, Process> =>
  Effect.gen(function* runNewJobProgram() {
    const manifest = yield* buildNewJobManifest(request);
    const text = renderManifest(manifest);
    if (request.print) {
      return { exitCode: 0, stderr: [], stdout: lines(text) };
    }
    const process = yield* Process;
    const result = yield* process
      .run({ args: ["apply", "-f", "-"], command: "kubectl", stdin: text })
      .pipe(
        Effect.mapError(() =>
          newJobError("apply", "kubectl could not be started")
        )
      );
    if (result.exitCode !== 0) {
      return yield* newJobError(
        "apply",
        `kubectl apply exited with code ${result.exitCode}`
      );
    }
    return {
      exitCode: 0,
      stderr: [],
      stdout: [
        `==> job '${request.name}' created. logs: kubectl logs job/${request.name} -n sandbox -f`,
      ],
    };
  });

// A usage mistake keeps the old script's exit 2 and prints only the usage
// line; everything else is a failed run and exits 1 with the tool's prefix.
export const runNewJobCli = (args: readonly string[]) =>
  decodeArgs(args).pipe(
    Effect.flatMap(runNewJob),
    Effect.match({
      onFailure: (error: NewJobError): NewJobOutcome => ({
        exitCode: error.kind === "usage" ? 2 : 1,
        stderr: [
          error.kind === "usage" ? error.message : `[new-job] ${error.message}`,
        ],
        stdout: [],
      }),
      onSuccess: (outcome) => outcome,
    })
  );

import path from "node:path";

import {
  factoryMedicMarker,
  factoryProtectedPaths,
  verifyFor,
} from "@homelab/domain/factory-helpers";
import { Process } from "@homelab/process/process";
import { Data, Effect, FileSystem, Option } from "effect";

class PublishRefused extends Data.TaggedError("PublishRefused")<{
  readonly code: number;
  readonly message: string;
}> {}

const refuse = (code: number, message: string) =>
  new PublishRefused({ code, message });

interface Patch {
  readonly directory: string;
  readonly branch: string;
  readonly file: string;
  readonly expectedHead?: string;
}

export const publishPatch = Effect.fnUntraced(function* publishPatch({
  directory,
  branch,
  file,
  expectedHead,
}: Patch) {
  const leaf = branch.split("/").at(-1);
  if (leaf === "main" || leaf === "master") {
    return yield* refuse(
      97,
      "a protected branch — medic pushes PR branches only"
    );
  }
  if (!/^factory\/issue-.*\/.*$/u.test(branch)) {
    return yield* refuse(
      97,
      "not a factory/issue-* branch — medic never creates branches"
    );
  }
  const fs = yield* FileSystem.FileSystem;
  const artifact = path.resolve(file);
  const stat = yield* fs.stat(artifact).pipe(Effect.option);
  if (Option.isNone(stat) || stat.value.type !== "File") {
    return yield* refuse(96, "patch artifact missing");
  }

  const runner = yield* Process;
  const git = (args: readonly string[], failure: PublishRefused) =>
    runner.run({ args, command: "git", cwd: directory }).pipe(
      Effect.filterOrFail(
        (result) => result.exitCode === 0,
        () => failure
      ),
      Effect.mapError(() => failure),
      Effect.map((result) => result.stdout)
    );
  const ref = `refs/heads/${branch}`;
  const missing = refuse(
    95,
    "branch does not exist on origin — medic never creates branches"
  );
  const moved = refuse(
    94,
    "origin branch moved since detection — not overwriting it"
  );
  const remoteHead = () =>
    git(["ls-remote", "--exit-code", "origin", ref], missing).pipe(
      Effect.map((output) => output.split("\t")[0]?.trim() ?? ""),
      Effect.filterOrFail(
        (head) => head.length > 0,
        () => missing
      )
    );
  const head = yield* remoteHead();
  if (expectedHead && head !== expectedHead) {
    return yield* moved;
  }
  const checkout = refuse(93, "could not check out the repair branch");
  yield* git(["checkout", "-q", branch], checkout);
  const localHead = yield* git(["rev-parse", "HEAD"], checkout);
  if (localHead.trim() !== head) {
    return yield* moved;
  }

  const apply = refuse(92, "patch failed to apply to a clean index");
  yield* git(["diff", "--cached", "--quiet"], apply);
  yield* git(
    ["apply", "--index", "--whitespace=nowarn", "--", artifact],
    apply
  );
  const paths = yield* git(
    ["diff", "--cached", "--name-only", "--no-renames", "-z"],
    apply
  );
  if (paths.split("\0").some((filePath) => factoryProtectedPaths(filePath))) {
    return yield* refuse(97, "patch changes protected paths");
  }
  yield* git(
    [
      "commit",
      "-qm",
      "factory(medic): repair ci-red branch\n\nProduced by factory medic (profile: medic). Fixes the failing checks on\nthis PR branch only; never touches main, never force-pushes.",
    ],
    refuse(91, "nothing to commit after applying patch")
  );
  if ((yield* remoteHead()) !== head) {
    return yield* moved;
  }
  yield* git(
    ["push", "-q", "origin", `HEAD:${ref}`],
    refuse(90, "push rejected by remote (non-fast-forward?)")
  );
});

export const marker = (sha: string, state: "queued" | "failed") =>
  `<!-- ${Option.getOrThrow(factoryMedicMarker(sha, state))} -->`;

export interface Repair {
  readonly number: number;
  readonly branch: string;
  readonly sha: string;
}

export const failureComment = (sha: string) => `${marker(sha, "failed")}
## 🩺 Factory Medic — repair attempt failed

The repair dispatched for head \`${sha}\` did not turn it green (branch head unchanged, checks still red).

_Automated factory-medic run; comment auto-managed._`;

interface Brief {
  readonly repo: string;
  readonly repair: Repair;
  readonly names: string;
  readonly logs: string;
  readonly diff: string;
}

export const repairBrief = ({ repo, repair, names, logs, diff }: Brief) =>
  `${marker(repair.sha, "queued")}
## 🩺 Factory Medic brief — repair this ci-red PR

PR #${repair.number} is ci-red at head \`${repair.sha}\`. Fix the failing checks **on this branch only**.

| | |
|---|---|
| Failing checks | ${names || "see logs"} |
| Branch (push target) | \`${repair.branch}\` — the ONLY branch you may push to |
| Verification | \`${verifyFor(repo).trimEnd() || "none configured"}\` |

### Failing check logs (truncated)

\`\`\`
${logs || "no log captured"}
\`\`\`

### PR diff (truncated)

\`\`\`diff
${diff || "no diff"}
\`\`\`

Rules:
- Commit fixes to \`${repair.branch}\` ONLY. Never open a PR, never push to main, never force-push.
- Keep the fix minimal; re-run the verification command and make it pass.
- End with a one-paragraph report of what was broken and what the fix was.`;

import path from "node:path";

import { factoryProtectedPaths } from "@homelab/domain/factory-helpers";
import { Console, Effect, FileSystem } from "effect";

import { redact, TickFailure, trimOutput } from "./commands.ts";
import type { Artifacts, WorkerRun } from "./worker.ts";

const firstLines = (text: string, count: number) =>
  trimOutput(text).split("\n").slice(0, count).join("\n");

export const publish = Effect.fnUntraced(function* publish(
  run: WorkerRun,
  branch: string,
  title: string,
  artifacts: Artifacts
) {
  const { cmd, env, issue, labels, ledger, marker, profile, repair } = run;
  const { model, patchPath, reportBlock } = artifacts;
  const update = (
    status: Parameters<typeof marker.update>[0],
    detail: string
  ) => marker.update(status, detail, model);
  yield* update(
    "publishing",
    repair
      ? `_Applying the fix to PR #${repair.pr}..._`
      : "_Applying patch and opening draft PR..._"
  );

  const fs = yield* FileSystem.FileSystem;
  const cwd = path.join(run.tempDir, `publish-${issue}`);
  yield* fs.remove(cwd, { force: true, recursive: true });
  yield* fs.makeDirectory(cwd, { recursive: true });
  const url = `https://github.com/${ledger.repo}.git`;
  const remote = env.FACTORY_PUBLISH_REMOTE || url;
  const credential = env.GH_TOKEN ?? "";
  if (!env.FACTORY_PUBLISH_REMOTE && env.GH_TOKEN === undefined) {
    yield* Console.error("[orch] GH_TOKEN is required to publish to GitHub");
    return yield* new TickFailure({ code: 2 });
  }
  const auth = env.FACTORY_PUBLISH_REMOTE
    ? {}
    : {
        env: {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: `http.${url}.extraHeader`,
          GIT_TERMINAL_PROMPT: "0",
        },
        secrets: {
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${credential}`).toString("base64")}`,
        },
      };
  const git = (args: readonly string[]) =>
    cmd.text("git", args, undefined, { cwd });
  const gitRaw = (args: readonly string[]) => cmd.raw("git", args, { cwd });
  yield* cmd.text("git", ["clone", "-q", remote, "."], undefined, {
    cwd,
    ...auth,
  });
  yield* Console.log(
    `[orch] publish: cloned ${ledger.repo} @ ${yield* git(["rev-parse", "--short", "HEAD"])}`
  );
  yield* git(["config", "user.name", "factory-bot"]);
  yield* git(["config", "user.email", "factory@homelab.local"]);
  yield* git(
    repair
      ? ["checkout", "-q", "-B", branch, `origin/${branch}`]
      : ["checkout", "-qb", branch]
  );
  const applied = yield* gitRaw(["apply", "--whitespace=nowarn", patchPath]);
  yield* fs.writeFileString(
    path.join(run.tempDir, "apply-err"),
    applied.stderr
  );
  if (applied.exitCode !== 0) {
    yield* update(
      "failed",
      `Patch failed to apply to current base:

\`\`\`
${firstLines(redact(applied.stderr, credential), 10)}
\`\`\``
    );
    yield* ledger.edit(issue, [labels.in_progress], [labels.failed]);
    return;
  }
  yield* git(["add", "-A"]);
  const stat = yield* git(["diff", "--cached", "--stat"]);
  yield* Console.log(
    `[orch] publish: patch applied (${stat.split("\n").at(-1) ?? ""})`
  );
  const paths = yield* git(["diff", "--cached", "--name-only", "--no-renames"]);
  const protectedPaths = trimOutput(factoryProtectedPaths(paths));
  if (protectedPaths) {
    yield* update(
      "not published",
      `This patch changes paths that gate admission or merge, which a factory PR may not touch; a human has to make this change:

\`\`\`
${protectedPaths}
\`\`\`

${reportBlock}`
    );
    yield* ledger.park(issue, labels.in_progress);
    yield* Console.log(
      `[orch] issue #${issue}: patch touches protected paths, not published: ${protectedPaths.replaceAll("\n", " ")} `
    );
    return;
  }

  const attribution = model ? `\nModel: ${model}` : "";
  const message = repair
    ? `factory(medic): repair #${issue}

Produced by homelab software factory (${profile.name} profile, medic repair).${attribution}
Fixes the red checks on PR #${repair.pr}; refs #${issue}`
    : `factory: resolve #${issue}

Produced by homelab software factory (${profile.name} profile).${attribution}
Refs #${issue}`;
  yield* git(["commit", "-qm", message]);
  yield* Console.log(`[orch] publish: pushing branch ${branch}...`);
  const pinned =
    repair?.head_sha ??
    (yield* cmd.raw("git", ["ls-remote", remote, `refs/heads/${branch}`], {
      cwd,
      ...auth,
    })).stdout.split("\t")[0];
  const pushed = yield* cmd.raw(
    "git",
    [
      "push",
      "-q",
      ...(pinned ? [`--force-with-lease=${branch}:${pinned}`] : []),
      remote,
      branch,
    ],
    { cwd, ...auth }
  );
  if (pushed.exitCode !== 0) {
    yield* update(
      "failed",
      `Branch push failed:

\`\`\`
${firstLines(redact(pushed.stdout + pushed.stderr, credential), 5)}
\`\`\``
    );
    yield* ledger.edit(issue, [labels.in_progress], [labels.failed]);
    return;
  }
  if (repair) {
    const prUrl = `https://github.com/${ledger.repo}/pull/${repair.pr}`;
    yield* update(
      "published",
      `Repair pushed to PR: ${prUrl}

${reportBlock}

_Fix committed to the PR branch; CI reruns on the new head._`
    );
    yield* ledger.edit(issue, [labels.in_progress], [labels.draft_pr]);
    yield* ledger.comment(
      issue,
      `🩺 Medic repair pushed to ${prUrl} — CI reruns on the new head.`
    );
    yield* Console.log(`[orch] repair published to ${prUrl}`);
    return;
  }
  yield* Console.log("[orch] publish: branch pushed; opening draft PR...");
  const prUrl = yield* ledger.gh([
    "pr",
    "create",
    "-R",
    ledger.repo,
    "--draft",
    "--head",
    branch,
    "--base",
    "main",
    "--title",
    title,
    "--body",
    `## Factory Run — ${profile.name}

Closes #${issue}

> ⚠️ **Automated draft PR** produced by the homelab software factory.
> Requires CI green — the factory merges green runs automatically; human review welcome anytime.

**Verification:** see status comment on the linked issue.`,
  ]);
  yield* update(
    "published",
    `Draft PR: ${prUrl}

${reportBlock}

_Comment edited by factory; CI will run on the draft branch._`
  );
  yield* ledger.edit(issue, [labels.in_progress], [labels.draft_pr]);
  yield* ledger.comment(issue, `🏭 Draft PR ready: ${prUrl}`);
  yield* Console.log(`[orch] published ${prUrl}`);
});

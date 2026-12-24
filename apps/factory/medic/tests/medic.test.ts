import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { CommandSpec } from "@homelab/process/command";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import { Effect, Exit, Layer } from "effect";
import { expect } from "vitest";
import { parse } from "yaml";

import { runMedic } from "../main.ts";
import { publishPatch } from "../repair.ts";

const branch = "factory/issue-6/code-pr";
const sha = "1234567890abcdef1234567890abcdef12345678";
const repo = "gwkline/homelab";
const root = `repos/${repo}`;
const pullList = `${root}/pulls?state=open&per_page=100`;
const wipList = `${root}/issues?labels=factory/in-progress&state=open&per_page=100`;
const checksPath = `${root}/commits/${sha}/check-runs`;
const commentsPath = `${root}/issues/123/comments`;
const issuePath = `${root}/issues/6`;
const diffPath = `${root}/pulls/123.diff`;
const queued = `<!-- factory:medic:${sha}:queued -->`;
const failed = `<!-- factory:medic:${sha}:failed -->`;
const pull = { draft: true, head: { ref: branch, sha }, number: 123 };
const check = {
  conclusion: "failure",
  name: "lint",
  output: { summary: "syntax error" },
};
const fix = [
  "diff --git a/broken.sh b/broken.sh",
  "--- a/broken.sh",
  "+++ b/broken.sh",
  "@@ -1,2 +1,2 @@",
  " #!/bin/sh",
  "-echo (ok",
  "+echo ok",
  "",
].join("\n");

const fixture = () => {
  const state = {
    authFailures: 0,
    checks: { check_runs: [check] },
    comments: [] as string[],
    errors: new Map<string, number>(),
    labels: new Set<string>(),
    pulls: [[pull]],
    wip: [] as number[],
  };
  const calls: (readonly string[])[] = [];
  const bodies: string[] = [];
  const issueComments: string[] = [];
  const edits: string[] = [];
  const api = (args: readonly string[]) => {
    const [, sub, verb, endpoint, key, body] = args;
    if (
      sub === "-X" &&
      verb === "POST" &&
      endpoint === commentsPath &&
      key === "-f" &&
      body?.startsWith("body=")
    ) {
      const refusal = state.errors.get(
        body.includes("repair attempt failed") ? "record" : "brief"
      );
      if (refusal) {
        return refusal;
      }
      const text = body.slice(5);
      bodies.push(text);
      state.comments.push(text);
      return "{}";
    }
    if (sub !== "-X") {
      const endpointPath = args.at(-1);
      const refusal = endpointPath && state.errors.get(endpointPath);
      if (refusal) {
        return refusal;
      }
      switch (endpointPath) {
        case pullList: {
          return JSON.stringify(state.pulls);
        }
        case wipList: {
          return JSON.stringify(state.wip.map((number) => ({ number })));
        }
        case checksPath: {
          return JSON.stringify(state.checks);
        }
        case issuePath: {
          return JSON.stringify({
            labels: [...state.labels].map((name) => ({ name })),
          });
        }
        case commentsPath: {
          return JSON.stringify([
            [state.comments.map((text) => ({ body: text }))],
          ]);
        }
        case diffPath: {
          return fix;
        }
        default: {
          throw new Error(`Unexpected GitHub API call: ${endpointPath}`);
        }
      }
    }
    throw new Error("Unexpected GitHub API write");
  };
  const issue = (args: readonly string[]) => {
    const [, sub, number, flag, target, body] = args;
    expect([number, flag, target]).toEqual(["6", "-R", repo]);
    if (sub === "edit") {
      const label = args.at(-1) ?? "";
      const refusal =
        state.errors.get(`edit:${body}`) ?? state.errors.get(label);
      if (refusal) {
        return refusal;
      }
      expect(args.at(-2)).toBe("--add-label");
      expect(["factory/queued", "factory/stuck"]).toContain(label);
      edits.push(label);
      state.labels.add(label);
      return "";
    }
    if (sub === "comment" && body?.startsWith("--body=")) {
      const refusal = state.errors.get("issue comment");
      if (refusal) {
        return refusal;
      }
      issueComments.push(body);
      return "";
    }
    throw new Error(`Unexpected GitHub issue action: ${sub}`);
  };
  const invoke = (args: readonly string[]) => {
    const [tool, sub] = args;
    if (tool === "auth" && sub === "status") {
      if (state.authFailures > 0) {
        state.authFailures -= 1;
        return 1;
      }
      return "";
    }
    if (tool === "api") {
      return api(args);
    }
    if (tool === "issue") {
      return issue(args);
    }
    throw new Error(`Unexpected Medic command: ${tool} ${sub}`);
  };
  const gh = Layer.succeed(Process, {
    run: ({ args, command }: CommandSpec) =>
      Effect.sync(() => {
        expect(command).toBe("gh");
        calls.push(args);
        const result = invoke(args);
        return {
          command,
          exitCode: typeof result === "number" ? result : 0,
          stderr: "",
          stdout: typeof result === "string" ? result : "",
        };
      }),
  });
  return {
    bodies,
    calls,
    edits,
    issueComments,
    state,
    sweep: (env: NodeJS.ProcessEnv = {}) =>
      runMedic({ FACTORY_REPO: repo, GH_AUTH_SKIP: "1", ...env }).pipe(
        Effect.provide(Layer.merge(gh, NodeServices.layer))
      ),
  };
};

it.effect(
  "queues one red factory PR with a head-pinned repair brief, then waits for handoff",
  () =>
    Effect.gen(function* queueOnce() {
      const f = fixture();
      f.state.pulls[0]?.push({ ...pull, number: 456 });
      expect(yield* f.sweep()).toBe(0);
      expect(f.bodies).toHaveLength(1);
      const [brief] = f.bodies;
      expect(brief).toContain(queued);
      expect(brief).toContain("Factory Medic brief");
      expect(brief).toContain(branch);
      expect(brief).toContain(
        "Never open a PR, never push to main, never force-push"
      );
      expect(brief).toContain("shellcheck -s sh");
      expect(brief).toContain("syntax error");
      expect(brief).toContain("+echo ok");
      expect(f.edits).toEqual(["factory/queued"]);
      expect(f.issueComments[0]).toContain("attempt 1/3");
      expect(f.calls.flat()).not.toContain(`${root}/issues/456/comments`);
      expect(yield* f.sweep()).toBe(0);
      expect(f.bodies).toHaveLength(1);
      expect(f.edits).toHaveLength(1);
    })
);

it.effect(
  "never queues green, pending, unknown, unreadable, or non-factory PRs",
  () =>
    Effect.gen(function* skipNonRed() {
      const f = fixture();
      for (const conclusion of ["success", "queued", "startup_failure"]) {
        f.state.checks = { check_runs: [{ ...check, conclusion }] };
        expect(yield* f.sweep()).toBe(0);
      }
      f.state.checks = { check_runs: [check] };
      f.state.errors.set(checksPath, 9);
      expect(yield* f.sweep()).toBe(0);
      f.state.errors.clear();
      f.state.pulls = [
        [
          { ...pull, head: { ...pull.head, ref: "main" } },
          { ...pull, head: { ...pull.head, ref: "factory/issue-unmapped/pr" } },
        ],
      ];
      expect(yield* f.sweep()).toBe(0);
      expect(f.bodies).toEqual([]);
      expect(f.edits).toEqual([]);
    })
);

it.effect(
  "honors the concurrency cap, the skip list, and the issue's own in-progress label",
  () =>
    Effect.gen(function* capRepairs() {
      const f = fixture();
      f.state.wip = [3, 6];
      f.state.labels.add("factory/in-progress");
      expect(yield* f.sweep()).toBe(0);
      expect(f.calls.flat()).not.toContain(checksPath);
      expect(
        yield* f.sweep({
          FACTORY_MEDIC_MAX_CONCURRENT: "2",
          MEDIC_SKIP_ISSUES: "6",
        })
      ).toBe(0);
      expect(f.calls.flat()).toContain(checksPath);
      expect(f.bodies).toEqual([]);
      f.state.labels.clear();
      expect(
        yield* f.sweep({
          FACTORY_MEDIC_MAX_CONCURRENT: "2",
          MEDIC_SKIP_ISSUES: "6",
        })
      ).toBe(0);
      expect(f.edits).toEqual(["factory/queued"]);
    })
);

it.effect(
  "counts same-head attempts only, records a failed repair, then stops after escalation",
  () =>
    Effect.gen(function* exhaustBudget() {
      const f = fixture();
      f.state.comments.push("<!-- factory:medic:older-head:failed -->", queued);
      expect(yield* f.sweep()).toBe(0);
      expect(f.bodies[0]).toContain(failed);
      expect(f.bodies[1]).toContain(queued);
      expect(f.issueComments[0]).toContain("attempt 2/3");
      f.state.labels.delete("factory/queued");
      f.state.comments = [failed, failed, failed];
      expect(yield* f.sweep()).toBe(0);
      expect(f.edits).toEqual(["factory/queued", "factory/stuck"]);
      expect(f.issueComments[1]).toContain("gave up");
      expect(f.bodies).toHaveLength(2);
      expect(yield* f.sweep()).toBe(0);
      expect(f.edits).toHaveLength(2);
      expect(f.bodies).toHaveLength(2);
    })
);

it.effect(
  "dry runs without changing either ledger, even at the attempt limit",
  () =>
    Effect.gen(function* dryRun() {
      const f = fixture();
      f.state.comments.push(queued);
      const env = {
        FACTORY_MEDIC_DRY_RUN: "true",
        FACTORY_MEDIC_MAX_ATTEMPTS: "1",
      };
      expect(yield* f.sweep(env)).toBe(0);
      f.state.comments.push(failed);
      expect(yield* f.sweep(env)).toBe(0);
      expect(f.bodies).toEqual([]);
      expect(f.edits).toEqual([]);
      expect(f.issueComments).toEqual([]);
    })
);

it.effect("stops dispatch if a required PR comment cannot be posted", () =>
  Effect.gen(function* failedPrComment() {
    const f = fixture();
    f.state.comments.push(queued);
    f.state.errors.set("record", 8);
    expect(yield* f.sweep()).toBe(0);
    expect(f.bodies).toHaveLength(0);
    f.state.comments = [];
    f.state.errors.set("brief", 7);
    expect(yield* f.sweep()).toBe(0);
    expect(f.edits).toEqual([]);
    expect(f.issueComments).toEqual([]);
  })
);

it.effect(
  "preserves best-effort lookup and label fallback, but surfaces issue comment errors",
  () =>
    Effect.gen(function* failedLookup() {
      const f = fixture();
      for (const lookup of [
        wipList,
        issuePath,
        commentsPath,
        diffPath,
        "edit:--remove-label",
      ]) {
        f.state.errors.set(lookup, 9);
      }
      f.state.errors.set("issue comment", 17);
      expect(yield* f.sweep()).toBe(17);
      expect(f.edits).toEqual(["factory/queued"]);
      expect(f.bodies[0]).toContain("no diff");
      f.state.errors.delete(issuePath);
      expect(yield* f.sweep()).toBe(0);
      expect(f.edits).toHaveLength(1);
    })
);

it.effect(
  "does not retry ledger writes and stops on an escalation label error",
  () =>
    Effect.gen(function* failedEscalation() {
      const f = fixture();
      f.state.comments.push(failed);
      f.state.errors.set("factory/stuck", 19);
      expect(yield* f.sweep({ FACTORY_MEDIC_MAX_ATTEMPTS: "1" })).toBe(19);
      expect(
        f.calls.filter((args) => args.includes("factory/stuck"))
      ).toHaveLength(1);
      expect(f.issueComments).toEqual([]);
    })
);

it.effect(
  "retries authentication, never reads on auth exhaustion, and requires a repository",
  () =>
    Effect.gen(function* retryAuth() {
      const f = fixture();
      f.state.authFailures = 2;
      const env = {
        FACTORY_RETRY_ATTEMPTS: "2",
        FACTORY_RETRY_DELAY: "0",
        GH_AUTH_SKIP: "",
      };
      expect(yield* f.sweep({ FACTORY_REPO: "" })).toBe(2);
      expect(yield* f.sweep(env)).toBe(1);
      expect(f.calls).toEqual([
        ["auth", "status"],
        ["auth", "status"],
      ]);
      f.state.authFailures = 1;
      expect(yield* f.sweep(env)).toBe(0);
      expect(f.calls.slice(2, 4)).toEqual([
        ["auth", "status"],
        ["auth", "status"],
      ]);
      expect(f.edits).toEqual(["factory/queued"]);
    })
);

const git = (cwd: string, ...args: readonly string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
const shellSyntax = (file: string) =>
  execFileSync("sh", ["-n", file], { stdio: "ignore" });

it.live(
  "repairs a real bare-remote branch in one fast-forward and refuses unsafe publication",
  () =>
    Effect.gen(function* publishToBareRemote() {
      const dir = mkdtempSync(path.join(tmpdir(), "medic-"));
      try {
        const bare = path.join(dir, "remote.git");
        const seed = path.join(dir, "seed");
        const clone = path.join(dir, "clone");
        const patch = path.join(dir, "fix.diff");
        const ref = `refs/heads/${branch}`;
        git(dir, "init", "-q", "--bare", "-b", "main", bare);
        git(dir, "init", "-q", "-b", "main", seed);
        for (const [key, value] of [
          ["user.email", "medic-test@local"],
          ["user.name", "medic-test"],
          ["commit.gpgsign", "false"],
        ] as const) {
          git(seed, "config", key, value);
        }
        writeFileSync(path.join(seed, "broken.sh"), "#!/bin/sh\necho (ok\n");
        expect(() => shellSyntax(path.join(seed, "broken.sh"))).toThrow();
        git(seed, "add", "broken.sh");
        git(seed, "commit", "-qm", "broken");
        const head = git(seed, "rev-parse", "HEAD");
        git(seed, "push", "-q", bare, `HEAD:${ref}`);
        git(seed, "commit", "-qm", "main", "--allow-empty");
        const main = git(seed, "rev-parse", "HEAD");
        git(seed, "push", "-q", bare, "HEAD:refs/heads/main");
        git(dir, "clone", "-q", bare, clone);
        for (const [key, value] of [
          ["user.email", "medic-test@local"],
          ["user.name", "medic-test"],
          ["commit.gpgsign", "false"],
        ] as const) {
          git(clone, "config", key, value);
        }
        writeFileSync(patch, fix);
        const live = Layer.merge(
          NodeServices.layer,
          ProcessLive.pipe(Layer.provide(NodeServices.layer))
        );
        const publish = (target: string, expectedHead: string, file = patch) =>
          publishPatch({
            branch: target,
            directory: clone,
            expectedHead,
            file,
          }).pipe(Effect.provide(live));
        const remote = () => git(bare, "rev-parse", ref);

        yield* publish(branch, head);
        const next = remote();
        expect(next).not.toBe(head);
        expect(git(bare, "rev-parse", `${next}^`)).toBe(head);
        expect(git(bare, "rev-parse", "refs/heads/main")).toBe(main);
        git(clone, "fetch", "-q", "origin");
        expect(git(clone, "rev-parse", `origin/${branch}`)).toBe(next);
        expect(() => shellSyntax(path.join(clone, "broken.sh"))).not.toThrow();

        for (const [target, code] of [
          ["main", 97],
          ["master", 97],
          ["factory/issue-6/master", 97],
          ["feature/x", 97],
          ["factory/issue-99/code-pr", 95],
          [branch, 94],
        ] as const) {
          const denied = yield* Effect.exit(publish(target, head));
          expect(denied).toEqual(Exit.fail(expect.objectContaining({ code })));
        }
        expect(
          yield* Effect.exit(publish(branch, next, path.join(dir, "missing")))
        ).toEqual(Exit.fail(expect.objectContaining({ code: 96 })));
        for (const protectedPath of [
          ".github/workflows/ci.yaml",
          "apps/factory/reviewer/run-reviewer.sh",
          "apps/factory/collector/config.ts",
          "apps/factory/lib/labels.json",
          "packages/domain/package.json",
          "packages/process/package.json",
          "package-lock.json",
          "apps/hermes/package.json",
          "renovate.json",
        ]) {
          writeFileSync(
            patch,
            `diff --git a/${protectedPath} b/${protectedPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${protectedPath}\n@@ -0,0 +1 @@\n+unexpected change\n`
          );
          expect(yield* Effect.exit(publish(branch, next))).toEqual(
            Exit.fail(
              expect.objectContaining({
                code: 97,
                message: "patch changes protected paths",
              })
            )
          );
          expect(remote()).toBe(next);
          expect(git(clone, "rev-parse", "HEAD")).toBe(next);
          git(clone, "restore", "--staged", "--worktree", "--", protectedPath);
        }
        expect(
          git(bare, "for-each-ref", "--format=%(refname)", "refs/heads").split(
            "\n"
          )
        ).toEqual([ref, "refs/heads/main"]);
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
    })
);

it("keeps the existing CronJob command without mounting a Kubernetes token", () => {
  const yaml = readFileSync(
    new URL(
      "../../../../deploy/factory/base/medic-cronjob.yaml",
      import.meta.url
    ),
    "utf-8"
  );
  expect(parse(yaml)).toMatchObject({
    spec: {
      jobTemplate: {
        spec: {
          template: {
            spec: {
              serviceAccountName: "factory-reviewer",
              automountServiceAccountToken: false,
              containers: [
                {
                  command: ["/reviewer/run-medic.sh"],
                  image: "ghcr.io/gwkline/homelab/factory/reviewer:latest",
                },
              ],
            },
          },
        },
      },
    },
  });
});

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";
import { expect } from "vitest";
import { parseAllDocuments } from "yaml";

import {
  checkedFixtureCommand,
  runFixtureCommand,
} from "../../test-fixture-process.ts";
import { WorkerJobManifestSchema } from "../worker-job.ts";

const entrypoint = fileURLToPath(new URL("../tick.ts", import.meta.url));
const profilePath = fileURLToPath(
  new URL(
    "../../../../deploy/factory/base/profile-code-pr.yaml",
    import.meta.url
  )
);
const json = Schema.fromJsonString(Schema.Unknown);
const decodeJob = Schema.decodeEffect(
  Schema.fromJsonString(WorkerJobManifestSchema)
);

const kubectl = `#!/usr/bin/env node
import * as fs from "node:fs";
const env = process.env;
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(env.FIX + "/kubectl.log", "kubectl " + args + "\\n");
if (args.includes("get configmap")) {
  process.stdout.write(fs.readFileSync(env.FIX + "/profile.json"));
} else if (args.startsWith("apply -f ")) {
  fs.copyFileSync(process.argv[4], env.FIX + "/worker-job.json");
  console.log("job.batch/x created");
} else if (args.includes("get job") && args.includes("Complete") && !env.JOB_FAILED) {
  console.log("True");
} else if (args.includes("get job") && args.includes("Failed") && env.JOB_FAILED) {
  console.log("True");
} else if (args.includes("get pods")) {
  console.log(args.includes("exitCode") ? env.EXIT_CODES || "" : "worker-pod");
} else if (args.includes("logs job/")) {
  console.log(env.JOB_LOG || "");
} else if (args.includes("logs -n sandbox worker-pod -c worker")) {
  console.log("---PATCH_B64_BEGIN---");
  console.log(fs.readFileSync(env.FIX + "/patch.diff").toString("base64"));
  console.log("---PATCH_B64_END---");
}
`;

const gh = `#!/usr/bin/env node
import * as fs from "node:fs";
const env = process.env;
const issue = env.ISSUE;
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(env.FIX + "/gh.log", "gh " + args + "\\n");
if (args.includes("issues?labels=factory/queued")) {
  console.log(issue);
} else if (args.endsWith("/issues/" + issue + " --jq .title")) {
  console.log("Fixture issue");
} else if (args.includes("/issues/" + issue + " --jq [.labels")) {
  console.log(env.NEEDS || "");
} else if (args.includes("issues/" + issue + "/comments?per_page=100")) {
  console.log(1);
} else if (args.includes("--paginate")) {
  console.log(env.PR_COMMENTS || "[]");
} else if (args.includes("commits/") && args.includes("check-runs")) {
  console.log(env.CHECKS_JSON || '{"check_runs":[]}');
} else if (args.startsWith("pr list")) {
  console.log(JSON.stringify(env.PR_HEAD_SHA ?
    [{number: Number(env.PR_NUMBER || 500), headRefOid: env.PR_HEAD_SHA}] : []));
} else if (args.startsWith("issue comment " + issue)) {
  console.log("https://github.com/gwkline/homelab/issues/" + issue + "#issuecomment-99");
} else if (args.startsWith("issue view")) {
  console.log(JSON.stringify({ number: Number(issue), title: "Fixture issue", body: "edit a file", url: "u" }));
} else if (args.startsWith("pr create")) {
  console.log("https://github.com/gwkline/homelab/pull/500");
} else if (args.includes("issues/comments/99")) {
  const body = process.argv.find((arg) => arg.startsWith("body="));
  if (body) fs.writeFileSync(env.FIX + "/status.md", body.slice(5) + "\\n");
}
`;

const protectedManifests = [
  "packages/domain/package.json",
  "packages/process/package.json",
  "package-lock.json",
  "package.json",
];

const fixture = Effect.gen(function* fixture() {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({
    prefix: "factory-tick-cli-",
  });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  const env = {
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (args: readonly string[], cwd = root) =>
    checkedFixtureCommand("git", args, { cwd, env });
  const write = Effect.fnUntraced(function* write(file: string, text: string) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, text);
  });
  yield* git(["init", "-q", "--bare", "-b", "main", origin]);
  yield* git(["clone", "-q", origin, seed]);
  yield* git([
    "config",
    "--file",
    env.GIT_CONFIG_GLOBAL,
    "user.name",
    "fixture",
  ]);
  yield* git([
    "config",
    "--file",
    env.GIT_CONFIG_GLOBAL,
    "user.email",
    "fixture@localhost",
  ]);
  yield* write(path.join(seed, "README.md"), "hello\n");
  yield* write(path.join(seed, ".github/workflows/ci.yaml"), "name: ci\n");
  for (const manifest of [...protectedManifests, "packages/api/package.json"]) {
    yield* write(path.join(seed, manifest), "{}\n");
  }
  yield* git(["add", "--all"], seed);
  yield* git(["commit", "-qm", "init"], seed);
  yield* git(["push", "-q", "origin", "HEAD:main"], seed);

  const main = (yield* git(["rev-parse", "main"], seed)).trim();
  const repair = "factory/issue-46/code-pr";
  yield* git(["switch", "-qc", repair], seed);
  yield* write(path.join(seed, "broken.sh"), "#!/bin/sh\necho (broken\n");
  yield* git(["add", "broken.sh"], seed);
  yield* git(["commit", "-qm", "break: deliberate red head"], seed);
  yield* git(["push", "-q", "origin", repair], seed);
  const head = (yield* git(["rev-parse", "HEAD"], seed)).trim();
  yield* git(["switch", "-q", "main"], seed);

  const [profile] = parseAllDocuments(yield* fs.readFileString(profilePath));
  const profileJson = yield* Schema.decodeUnknownEffect(Schema.String)(
    profile?.getIn(["data", "profile.json"])
  );
  yield* write(path.join(root, "profile.json"), profileJson);
  const ghBin = path.join(root, "gh.mjs");
  const kubectlBin = path.join(root, "kubectl.mjs");
  yield* fs.writeFileString(ghBin, gh, { mode: 0o755 });
  yield* fs.writeFileString(kubectlBin, kubectl, {
    mode: 0o755,
  });

  const patch = Effect.fnUntraced(function* patch(relative: string) {
    const file = path.join(seed, relative);
    const original = yield* fs.readFileString(file);
    yield* fs.writeFileString(file, `${original}edited by the agent\n`);
    const diff = yield* git(["diff", "--", relative], seed);
    yield* fs.writeFileString(file, original);
    yield* write(path.join(root, "patch.diff"), diff);
  });

  const tick = Effect.fnUntraced(function* tick(
    issue: number,
    extra: Record<string, string> = {}
  ) {
    const ghLog = path.join(root, "gh.log");
    const kubeLog = path.join(root, "kubectl.log");
    yield* write(ghLog, "");
    yield* write(kubeLog, "");
    yield* write(path.join(root, "status.md"), "");
    const output = yield* checkedFixtureCommand(
      process.execPath,
      [entrypoint],
      {
        env: {
          ...env,
          FIX: root,
          ISSUE: String(issue),
          FACTORY_REPO: "gwkline/homelab",
          GH_TOKEN: "fixture-token",
          GH_BIN: ghBin,
          KUBECTL_BIN: kubectlBin,
          KNOWLEDGE_SEARCH_URL: "",
          FACTORY_PUBLISH_REMOTE: pathToFileURL(origin).href,
          ...extra,
        },
      }
    );
    return {
      gh: yield* fs.readFileString(ghLog),
      kubectl: yield* fs.readFileString(kubeLog),
      status: yield* fs.readFileString(path.join(root, "status.md")),
      output,
    };
  });

  const hasBranch = (issue: number) =>
    runFixtureCommand(
      "git",
      [
        "rev-parse",
        "-q",
        "--verify",
        `refs/heads/factory/issue-${issue}/code-pr`,
      ],
      { cwd: origin, env }
    ).pipe(Effect.map(({ code }) => code === 0));

  const requeue = {
    PR_HEAD_SHA: head,
    PR_COMMENTS: yield* Schema.encodeEffect(json)([
      [
        {
          body: `<!-- factory:medic:${head}:queued -->\n## 🩺 Factory Medic brief — repair this ci-red PR`,
        },
      ],
    ]),
  };
  return {
    fs,
    root,
    origin,
    git,
    patch,
    tick,
    hasBranch,
    main,
    head,
    repair,
    requeue,
  };
});

const checks = (conclusion: string, summary: string) =>
  JSON.stringify({
    check_runs: [{ name: "ci / verify", conclusion, output: { summary } }],
  });

it.live(
  "CLI ticks publish, repair and park against a local Git origin",
  () =>
    Effect.gen(function* scenarios() {
      const f = yield* fixture;
      yield* f.patch("README.md");
      const published = yield* f.tick(41);
      expect(yield* f.hasBranch(41)).toBe(true);
      expect(published.gh).toMatch(/^gh pr create .*--draft/mu);
      expect(published.gh).toMatch(
        /issue edit 41 .*--add-label factory\/draft-pr/u
      );

      yield* f.patch(".github/workflows/ci.yaml");
      const workflow = yield* f.tick(42);
      expect(yield* f.hasBranch(42)).toBe(false);
      expect(workflow.gh).not.toMatch(/^gh pr create/mu);
      expect(workflow.gh).toMatch(
        /issue edit 42 .*--add-label factory\/failed --add-label factory\/stuck/u
      );
      expect(workflow.status).toContain(".github/workflows/ci.yaml");
      expect(workflow.output).toContain("not published");

      for (const [index, manifest] of protectedManifests.entries()) {
        const issue = 60 + index;
        yield* f.patch(manifest);
        const protectedPatch = yield* f.tick(issue);
        expect(yield* f.hasBranch(issue), manifest).toBe(false);
        expect(protectedPatch.gh, manifest).not.toMatch(/^gh pr create/mu);
        expect(protectedPatch.gh, manifest).toMatch(
          new RegExp(
            `issue edit ${issue} .*--add-label factory/failed --add-label factory/stuck`,
            "u"
          )
        );
        expect(protectedPatch.status.split("\n")).toContain(manifest);
      }

      yield* f.patch("packages/api/package.json");
      const unrelated = yield* f.tick(64);
      expect(yield* f.hasBranch(64)).toBe(true);
      expect(unrelated.gh).toMatch(/^gh pr create .*--draft/mu);

      const needs = yield* f.tick(43, { NEEDS: "cluster" });
      expect(needs.kubectl).not.toMatch(/^kubectl apply/mu);
      expect(needs.gh).toMatch(
        /issue edit 43 .*--remove-label factory\/queued --add-label factory\/failed --add-label factory\/stuck/u
      );
      expect(needs.gh).toMatch(
        /issue comment 43 .*Not attemptable in profile `code-pr`: this issue needs cluster/u
      );

      const cannotAttempt = yield* f.tick(44, {
        JOB_FAILED: "1",
        EXIT_CODES: "78 ",
        JOB_LOG:
          "[prepare] CANNOT ATTEMPT: private skills sync failed (Authentication failed); check that the github-token Secret can read the skills repo",
      });
      expect(cannotAttempt.gh).toMatch(
        /issue edit 44 .*--remove-label factory\/in-progress --add-label factory\/failed --add-label factory\/stuck/u
      );
      expect(cannotAttempt.gh).not.toMatch(
        /issue edit 44 .*--add-label factory\/queued/u
      );
      expect(cannotAttempt.status).toContain(
        "Cannot attempt:** private skills sync failed (Authentication failed)"
      );

      const retry = yield* f.tick(45, {
        JOB_FAILED: "1",
        EXIT_CODES: "0 1",
        JOB_LOG: "[worker] agent command failed (exit 1)",
      });
      expect(retry.gh).toMatch(
        /issue edit 45 .*--remove-label factory\/in-progress --add-label factory\/queued/u
      );

      yield* f.patch("README.md");
      const repair = yield* f.tick(46, {
        ...f.requeue,
        PR_NUMBER: "507",
        CHECKS_JSON: checks("failure", "shellcheck failed on broken.sh"),
      });
      expect(repair.kubectl).toMatch(/^kubectl apply/mu);
      expect(repair.gh).not.toMatch(/^gh pr create/mu);
      expect(repair.gh).toMatch(
        /issue edit 46 .*--remove-label factory\/in-progress --add-label factory\/draft-pr/u
      );
      expect(
        (yield* f.git(
          ["rev-parse", `refs/heads/${f.repair}^`],
          f.origin
        )).trim()
      ).toBe(f.head);
      expect(
        yield* f.git(
          ["show", "-s", "--format=%s", `refs/heads/${f.repair}`],
          f.origin
        )
      ).toContain("factory(medic): repair #46");
      expect(repair.status).toContain("Repair pushed to");
      const job = yield* decodeJob(
        yield* f.fs.readFileString(path.join(f.root, "worker-job.json"))
      );
      const { containers, initContainers } = job.spec.template.spec;
      expect(initContainers[0]?.env).toContainEqual({
        name: "FACTORY_CLONE_REF",
        value: f.repair,
      });
      const briefEnv = containers[0]?.env.find(
        ({ name }) => name === "FACTORY_BRIEF_B64"
      );
      const brief = yield* Schema.decodeEffect(json)(
        Buffer.from(
          briefEnv && "value" in briefEnv ? briefEnv.value : "",
          "base64"
        ).toString("utf-8")
      );
      expect(brief).toMatchObject({
        repair: {
          pr: 507,
          branch: f.repair,
          head_sha: f.head,
          failing_checks: expect.stringContaining("ci / verify"),
        },
        knowledge: { status: "disabled" },
      });

      const duplicate = yield* f.tick(47, {
        PR_HEAD_SHA: f.head,
        PR_NUMBER: "508",
      });
      expect(duplicate.kubectl).not.toMatch(/^kubectl apply/mu);
      expect(duplicate.gh).toMatch(
        /issue edit 47 .*--remove-label factory\/queued --remove-label factory\/in-progress --add-label factory\/draft-pr/u
      );

      const stale = yield* f.tick(48, {
        ...f.requeue,
        PR_HEAD_SHA: f.main,
        PR_NUMBER: "508",
      });
      expect(stale.kubectl).not.toMatch(/^kubectl apply/mu);
      expect(stale.gh).toMatch(
        /issue edit 48 .*--remove-label factory\/queued --add-label factory\/draft-pr/u
      );

      const green = yield* f.tick(49, {
        ...f.requeue,
        PR_NUMBER: "509",
        CHECKS_JSON: checks("success", "ok"),
      });
      expect(green.kubectl).not.toMatch(/^kubectl apply/mu);
      expect(green.gh).toMatch(
        /issue edit 49 .*--remove-label factory\/queued --add-label factory\/draft-pr/u
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  90_000
);

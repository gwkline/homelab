import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import {
  Cause,
  Console,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Result,
} from "effect";
import { ChildProcessSpawner, make } from "effect/process/ChildProcessSpawner";

import { commands, legacyKnowledge, TickFailure } from "./commands.ts";
import type { TickEnv } from "./commands.ts";
import { decodeLabels, makeLedger, makeMarker, timestamp } from "./ledger.ts";
import { publish } from "./publish.ts";
import { resolveProfile, runWorker } from "./worker.ts";
import type { KnowledgeRunner } from "./worker.ts";

interface TickOptions {
  readonly env: TickEnv;
  readonly knowledge: KnowledgeRunner;
  readonly libraryFallback: string;
  readonly tempDir: string;
}

const authenticate = Effect.fnUntraced(function* authenticate(
  cmd: Effect.Success<ReturnType<typeof commands>>,
  env: TickEnv
) {
  if (env.GH_AUTH_SKIP) {
    return true;
  }
  const attempts = Number(env.FACTORY_RETRY_ATTEMPTS || "5");
  let delay = Number(env.FACTORY_RETRY_DELAY || "2");
  for (let attempt = 1; ; attempt += 1) {
    if ((yield* cmd.raw("gh", ["auth", "status"])).exitCode === 0) {
      return true;
    }
    if (!(attempt < attempts)) {
      return false;
    }
    yield* Effect.sleep(`${Math.max(0, delay)} seconds`);
    delay *= 2;
  }
});

export const tick = Effect.fnUntraced(function* tick({
  env,
  knowledge,
  libraryFallback,
  tempDir,
}: TickOptions) {
  const fs = yield* FileSystem.FileSystem;
  const primary = env.FACTORY_LIB_DIR || "/usr/local/lib/factory";
  const directory = (yield* fs
    .exists(path.join(primary, "factory.sh"))
    .pipe(Effect.orElseSucceed(() => false)))
    ? primary
    : libraryFallback;
  const labelPath = path.join(directory, "labels.json");
  const labels = yield* Effect.result(
    fs.readFileString(labelPath).pipe(Effect.flatMap(decodeLabels))
  );
  if (Result.isFailure(labels)) {
    yield* Console.error(
      `factory.sh: cannot read the label list from ${labelPath}`
    );
    return 78;
  }
  const repo = env.FACTORY_REPO;
  if (!repo) {
    yield* Console.error("FACTORY_REPO required (owner/name)");
    return 2;
  }
  if (
    !(env.FACTORY_REPOS || "gwkline/homelab,gwkline/launchpad")
      .split(",")
      .includes(repo)
  ) {
    yield* Console.error(
      `[orch] repo ${repo} not whitelisted for factory runs`
    );
    return 78;
  }
  const profileName = env.FACTORY_PROFILE || env.PROFILE || "code-pr";
  const version = env.FACTORY_WORKFLOW_VERSION || "v1";
  const cmd = yield* commands(env);
  const ledger = makeLedger(cmd, repo, labels.success);
  let issue = "";
  const run = Effect.gen(function* run() {
    if (!(yield* authenticate(cmd, env))) {
      yield* Console.error("[orch] no gh auth");
      return 1;
    }
    yield* ledger.reclaim(profileName, env.FACTORY_STALE_HOURS || "2");
    issue = yield* ledger.pick(env.FACTORY_ISSUE);
    if (!issue) {
      yield* Console.log(`[orch] ${yield* timestamp} nothing queued`);
      return 0;
    }
    const title = yield* ledger.api(
      `issues/${issue}`,
      ".title",
      `issue #${issue}`
    );
    yield* Console.log(
      `[orch] ${yield* timestamp} picked issue #${issue}: ${title}`
    );
    const branch = ledger.branchFor(issue, profileName);
    const started = yield* timestamp;
    const existing = yield* ledger.existing(issue, branch);
    if (existing.kind === "skip") {
      return 0;
    }
    const profile = yield* resolveProfile(
      cmd,
      profileName,
      env.WORKER_IMAGE_OVERRIDE
    );
    if (!profile) {
      const cm = `factory-profile-${profileName}`;
      yield* Console.error(
        `[orch] FATAL: cannot resolve a complete RunProfile from configmap ${cm} (RBAC? profile not applied?)`
      );
      yield* ledger.edit(
        issue,
        [labels.success.in_progress],
        [labels.success.failed]
      );
      return 1;
    }
    const needs = yield* ledger.api(
      `issues/${issue}`,
      '[.labels[].name | select(startswith("needs:")) | ltrimstr("needs:")] | join(" ")',
      ""
    );
    const capabilities = profile.capabilities ?? [];
    const missing = needs
      .split(" ")
      .filter(
        (need) =>
          need && !capabilities.some((capability) => capability === need)
      )
      .join(", ");
    if (missing) {
      yield* ledger.park(issue, labels.success.queued);
      yield* ledger.comment(
        issue,
        `🚫 Not attemptable in profile \`${profileName}\`: this issue needs ${missing}, which the profile does not provide (it has: ${capabilities.join(", ")}). Parked on \`${labels.success.stuck}\` instead of retrying: do it by hand, or relabel \`${labels.success.queued}\` once a profile can.`
      );
      yield* Console.log(
        `[orch] issue #${issue}: needs ${missing}, which profile ${profileName} lacks — parked`
      );
      return 0;
    }
    const marker = makeMarker(ledger, {
      issue,
      requestedBy: env.FACTORY_TRIGGERED_BY || "",
      startedAt: started,
      workerModel: env.WORKER_MODEL || "",
      workflow: { image: profile.image, profile: profileName, version },
    });
    yield* ledger.edit(
      issue,
      [labels.success.queued],
      [labels.success.in_progress]
    );
    yield* marker.create();
    const worker = {
      cmd,
      env,
      issue,
      labels: labels.success,
      ledger,
      marker,
      profile,
      repair: existing.kind === "repair" ? existing.brief : null,
      started,
      tempDir,
      version,
    };
    const artifacts = yield* runWorker(worker, knowledge);
    if (artifacts) {
      yield* publish(worker, branch, title, artifacts);
    }
    return 0;
  }).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        error instanceof TickFailure
          ? Effect.succeed(error.code)
          : Console.error(
              "[orch] tick could not read or write its run data"
            ).pipe(Effect.as(1)),
      onSuccess: Effect.succeed,
    }),
    Effect.onExit((exit) => {
      const code = Exit.match(exit, {
        onFailure: (cause) => (Cause.hasInterrupts(cause) ? 143 : 1),
        onSuccess: (value) => value,
      });
      return issue && code !== 0 ? ledger.cleanup(issue, code) : Effect.void;
    })
  );
  return yield* run;
});

const processLayer = (env: TickEnv) => {
  const binaries = new Map([
    ["gh", env.GH_BIN || "gh"],
    ["git", "/usr/bin/git"],
    ["kubectl", env.KUBECTL_BIN || "/usr/local/bin/kubectl"],
  ]);
  return ProcessLive.pipe(
    Layer.provide(
      Layer.effect(
        ChildProcessSpawner,
        Effect.gen(function* resolveBinaries() {
          const spawner = yield* ChildProcessSpawner;
          return make((spec) => {
            if (spec._tag !== "StandardCommand") {
              return spawner.spawn(spec);
            }
            const binary = binaries.get(spec.command) ?? spec.command;
            return spawner.spawn({ ...spec, command: binary });
          });
        })
      )
    ),
    Layer.provide(NodeServices.layer)
  );
};

const main = (env: TickEnv) => {
  const legacy = import.meta.dirname;
  return tick({
    env,
    knowledge: (repo, issuePath, outPath) =>
      legacyKnowledge(legacy, repo, issuePath, outPath, env.GH_TOKEN).pipe(
        Effect.provide(NodeServices.layer)
      ),
    libraryFallback: path.join(import.meta.dirname, "../lib"),
    tempDir: "/tmp",
  }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, processLayer(env))),
    Effect.tap((code) =>
      Effect.sync(() => {
        process.exitCode = code;
      })
    )
  );
};

if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(main(process.env), { disableErrorReporting: true });
}

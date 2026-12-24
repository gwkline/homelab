import path from "node:path";

import { DateTime, Effect } from "effect";
import { FileSystem } from "effect/FileSystem";

import {
  check,
  command,
  deployerObjects,
  err,
  ExitCode,
  fail,
  goodRolloutPatch,
  jq,
  out,
  report,
  runMain,
  spawn,
  stripNewlines,
  workflowRuns,
} from "./shared.ts";

const repo = "gwkline/homelab";
const depth = 100;
const desktopBase = "deploy/t3code-desktop/base";
const targets = [
  [
    "deploy/factory/base",
    "ConfigMap",
    "CronJob",
    "ExternalSecret",
    "NetworkPolicy",
    "ServiceAccount",
  ],
  ["deploy/hermes/base", "StatefulSet"],
  ["deploy/knowledge/base", "Deployment", "NetworkPolicy"],
  ["deploy/console/base", "Deployment"],
  ["deploy/t3code/base", "StatefulSet"],
  ["deploy/t3code-desktop/base", "StatefulSet"],
  ["deploy/work-t3code/base", "StatefulSet"],
  ["deploy/work-t3code-desktop/base", "StatefulSet", "ConfigMap"],
] as const;

const ssa = ["--server-side", "--field-manager=deployer", "--force-conflicts"];
const eastern = DateTime.zoneMakeNamedUnsafe("America/New_York");
const desktopWindowOpen = DateTime.now.pipe(
  Effect.map((now) => {
    const hour = DateTime.getPart(DateTime.setZone(now, eastern), "hour");
    return hour >= 3 && hour < 6;
  })
);
const deferDesktop = out(
  "deferring agents/statefulset/t3code-desktop until 03:00–06:00 America/New_York\n"
);
const short = (sha: string) => sha.slice(0, 7);
const lines = (text: string) =>
  text === "" ? [] : text.replace(/\n$/u, "").split("\n");
const secondWord = (line: string) => line.trim().split(/\s+/u)[1] ?? "";

const readRuns = Effect.fnUntraced(function* readRuns(
  workflow: "ci" | "e2e",
  work: string,
  cwd: string
) {
  const fs = yield* FileSystem;
  const runsFile = path.join(work, `${workflow}-runs.json`);
  const label = workflow.toUpperCase();
  const fetched = yield* report(
    yield* spawn(
      "curl",
      [
        "-fsS",
        "-o",
        runsFile,
        `https://api.github.com/repos/${repo}/actions/workflows/${workflow}.yaml/runs?branch=main&per_page=100`,
      ],
      { cwd }
    )
  );
  if (fetched.exitCode !== 0) {
    return yield* fail(
      `cannot read ${label} runs from the GitHub API; applying nothing`
    );
  }
  const runs = yield* report(
    yield* workflowRuns(workflow, yield* fs.readFileString(runsFile))
  );
  if (runs.exitCode !== 0) {
    return yield* fail(
      `cannot parse ${label} runs from the GitHub API; applying nothing`
    );
  }
  return lines(runs.stdout).map((line) => {
    const [sha = "", status = "", conclusion = ""] = line.trim().split(/\s+/u);
    return { conclusion, sha, status };
  });
});

const workflowState = (
  head: string,
  records: readonly { sha: string; status: string; conclusion: string }[]
) => {
  const latest = records.find(({ sha }) => sha === head);
  if (!latest) {
    return "not started";
  }
  return latest.status === "completed" ? latest.conclusion : latest.status;
};

const documents = (text: string) => {
  const docs: { kind: string; lines: string[] }[] = [];
  let doc = { kind: "", lines: [] as string[] };
  for (const line of lines(text)) {
    if (line.startsWith("---")) {
      docs.push(doc);
      doc = { kind: "", lines: [] };
    } else {
      if (line.startsWith("kind:")) {
        doc.kind = secondWord(line);
      }
      doc.lines.push(line);
    }
  }
  docs.push(doc);
  return docs;
};

const render = Effect.fnUntraced(function* render(cwd: string) {
  let regular = "";
  let desktop = "";
  for (const [directory, ...kinds] of targets) {
    const yaml = yield* check(
      yield* command("kubectl", ["kustomize", directory], { cwd })
    );
    const selected = new Set<string>(kinds);
    for (const doc of documents(yaml)) {
      if (selected.has(doc.kind)) {
        const document = `---\n${doc.lines.join("\n")}\n`;
        if (directory === desktopBase) {
          desktop += document;
        } else {
          regular += document;
        }
      }
    }
  }
  return { desktop, regular };
});

const workloads = (text: string) =>
  documents(text).flatMap(({ kind, lines: body }) => {
    if (kind !== "Deployment" && kind !== "StatefulSet") {
      return [];
    }
    let meta = false;
    let name = "";
    let ns = "";
    for (const line of body) {
      if (/^[^ ]/u.test(line)) {
        meta = line.startsWith("metadata:");
      }
      if (meta && line.startsWith("  name:")) {
        name = secondWord(line);
      }
      if (meta && line.startsWith("  namespace:")) {
        ns = secondWord(line);
      }
    }
    return [{ name: `${kind.toLowerCase()}/${name}`, ns }];
  });

const ghcrToken = Effect.fnUntraced(function* ghcrToken(
  image: string,
  cwd: string
) {
  const response = yield* report(
    yield* spawn(
      "curl",
      ["-fsS", `https://ghcr.io/token?scope=repository:${image}:pull`],
      { cwd }
    )
  );
  return (
    response.stdout.match(/"token":"(?<token>[^"]*)"/u)?.groups?.token ?? ""
  );
});

const imageTag = Effect.fnUntraced(function* imageTag(
  image: string,
  cwd: string,
  candidates: readonly string[]
) {
  const fs = yield* FileSystem;
  const token = yield* ghcrToken(image, cwd);
  const tags = yield* Effect.scoped(
    Effect.gen(function* tags() {
      const dir = yield* fs.makeTempDirectoryScoped();
      const page = path.join(dir, "tags");
      const headers = path.join(dir, "headers");
      const found = new Set<string>();
      let next = `/v2/${image}/tags/list?n=1000`;
      while (next) {
        const result = yield* report(
          yield* spawn(
            "curl",
            [
              "-fsS",
              "-D",
              headers,
              "-o",
              page,
              "-H",
              "@-",
              `https://ghcr.io${next}`,
            ],
            { cwd, stdin: `Authorization: Bearer ${token}\n` }
          )
        );
        if (result.exitCode !== 0) {
          return yield* fail(
            `cannot list the tags of ghcr.io/${image}; applying nothing`
          );
        }
        const body = yield* fs.readFileString(page);
        for (const match of body.matchAll(/"(?<tag>sha-[0-9a-f]+)"/gu)) {
          if (match.groups?.tag !== undefined) {
            found.add(match.groups.tag);
          }
        }
        const responseHeaders = yield* fs.readFileString(headers);
        next =
          responseHeaders.match(/^link: <(?<next>[^>]*)>/imu)?.groups?.next ??
          "";
      }
      return found;
    })
  );
  const tag = candidates.find((candidate) => tags.has(candidate));
  if (tag === undefined) {
    return yield* fail(
      `no green build of ghcr.io/${image} in the last ${
        depth
      } commits; applying nothing`
    );
  }
  return tag;
});

const ghcrDigest = Effect.fnUntraced(function* ghcrDigest(
  image: string,
  tag: string,
  cwd: string
) {
  const token = yield* ghcrToken(image, cwd);
  const response = yield* report(
    yield* spawn(
      "curl",
      [
        "-fsSI",
        "-H",
        "@-",
        "-H",
        "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json",
        `https://ghcr.io/v2/${image}/manifests/${tag}`,
      ],
      { cwd, stdin: `Authorization: Bearer ${token}\n` }
    )
  );
  const digest = response.stdout.match(
    /^docker-content-digest: (?<digest>[^\r\n]+)/imu
  )?.groups?.digest;
  if (!digest) {
    return yield* fail(
      `cannot resolve ghcr.io/${image}:${tag}; applying nothing`
    );
  }
  return digest;
});

const syncWorkload = Effect.fnUntraced(function* syncWorkload(
  ns: string,
  name: string,
  sha: string,
  cwd: string
) {
  const args = ["-n", ns];
  const get = ["-n", ns, "get", name, "-o", "json"];
  const snapshot = yield* check(yield* command("kubectl", get, { cwd }));
  const identityFilter = ["-ec", "[.metadata.uid, .metadata.generation]"];
  const identity = yield* check(yield* jq(identityFilter, snapshot));
  yield* check(
    yield* command(
      "kubectl",
      [...args, "rollout", "status", name, "--timeout=150s"],
      { cwd }
    ),
    true
  );
  let output = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = yield* check(yield* command("kubectl", get, { cwd }));
    if (identity !== (yield* check(yield* jq(identityFilter, current)))) {
      return false;
    }
    const at = DateTime.formatIso(yield* DateTime.now).replace(/\.\d+Z$/u, "Z");
    const patch = stripNewlines(
      yield* check(yield* goodRolloutPatch(sha, at, current))
    );
    const result = yield* spawn(
      "kubectl",
      [...args, "patch", name, "--type=merge", "-p", patch],
      { cwd },
      "combined"
    );
    output = stripNewlines(result.stdout);
    if (result.exitCode === 0) {
      yield* out(`${output}\n`);
      return true;
    }
    if (!output.startsWith("Error from server (Conflict):")) {
      break;
    }
  }
  yield* err(`${output}\n`);
  return false;
});

const applyBatch = Effect.fnUntraced(function* applyBatch(
  yaml: string,
  candidates: readonly string[],
  sha: string,
  work: string,
  cwd: string,
  window?: Effect.Effect<boolean>
) {
  const fs = yield* FileSystem;
  let rendered = yaml;
  const refs = [
    ...new Set(
      rendered.match(/ghcr\.io\/gwkline\/homelab\/[a-z0-9/-]+:latest/gu)
    ),
  ].toSorted();
  for (const ref of refs) {
    const image = ref.slice("ghcr.io/".length, -":latest".length);
    const tag = yield* imageTag(image, cwd, candidates);
    const digest = yield* ghcrDigest(image, tag, cwd);
    yield* out(`ghcr.io/${image}:${tag} -> ${digest}\n`);
    rendered = rendered.replaceAll(ref, `ghcr.io/${image}@${digest}`);
  }

  const renderedFile = path.join(work, "rendered.yaml");
  const pinned = path.join(work, "pinned.json");
  yield* fs.writeFileString(renderedFile, rendered);
  const objects = yield* check(
    yield* command(
      "kubectl",
      [
        "create",
        "--dry-run=client",
        "--validate=false",
        "-f",
        renderedFile,
        "-o",
        "json",
      ],
      { cwd }
    )
  );
  yield* fs.writeFileString(
    pinned,
    yield* check(yield* deployerObjects(sha, objects))
  );
  const diff = yield* report(
    yield* command("kubectl", ["diff", ...ssa, "-f", pinned], { cwd }),
    true
  );
  if (diff.exitCode === 0) {
    yield* out(`${short(sha)}: no changes\n`);
  } else if (diff.exitCode === 1) {
    if (window && !(yield* window)) {
      yield* deferDesktop;
      return [];
    }
    yield* check(
      yield* command("kubectl", ["apply", ...ssa, "-f", pinned], { cwd }),
      true
    );
  } else {
    return yield* fail("server-side dry run failed; applying nothing");
  }
  return workloads(rendered);
});

export const deployProgram = (work = "/tmp/deployer") =>
  Effect.gen(function* deploy() {
    const fs = yield* FileSystem;
    yield* fs.remove(work, { force: true, recursive: true });
    yield* fs.makeDirectory(work, { recursive: true });
    const cwd = path.join(work, "repo");
    yield* check(
      yield* command("git", [
        "clone",
        "-q",
        "--filter=blob:none",
        "--no-checkout",
        `https://github.com/${repo}.git`,
        cwd,
      ]),
      true
    );
    const commits = lines(
      yield* check(
        yield* command(
          "git",
          ["rev-list", "--first-parent", `--max-count=${depth}`, "HEAD"],
          { cwd }
        )
      )
    );
    const ci = yield* readRuns("ci", work, cwd);
    const e2e = yield* readRuns("e2e", work, cwd);
    const green = new Set(
      ci
        .filter(({ conclusion }) => conclusion === "success")
        .map(({ sha }) => sha)
    );
    const newestE2ePassed = new Map<string, boolean>();
    for (const run of e2e) {
      if (!newestE2ePassed.has(run.sha)) {
        newestE2ePassed.set(
          run.sha,
          run.status === "completed" && run.conclusion === "success"
        );
      }
    }
    const head = commits[0] ?? "";
    yield* out(
      `main @ ${short(head)}: newest ci run ${workflowState(head, ci)}\n`
    );
    yield* out(
      `main @ ${short(head)}: newest e2e run ${workflowState(head, e2e)}\n`
    );
    const index = commits.findIndex(
      (sha) => green.has(sha) && newestE2ePassed.get(sha)
    );
    const sha = commits[index];
    if (sha === undefined) {
      return yield* fail(
        `no commit in the last ${depth} on main has green ci and e2e; applying nothing`
      );
    }
    yield* out(
      `deploying ${short(sha)}: the newest commit with successful ci and e2e runs\n`
    );
    const sparse = `${[
      ...targets.map(([dir]) => `/${dir}/`),
      "/deploy/components/",
    ].join("\n")}\n`;
    const checkout = yield* report(
      yield* command(
        "git",
        ["sparse-checkout", "set", "--no-cone", "--stdin"],
        { cwd, stdin: sparse }
      ),
      true
    );
    if (checkout.exitCode !== 0) {
      return yield* Effect.fail(new ExitCode(1));
    }
    yield* check(
      yield* command(
        "git",
        ["-c", "advice.detachedHead=false", "checkout", "-q", sha],
        { cwd }
      ),
      true
    );

    const { regular, desktop } = yield* render(cwd);
    const candidates = commits
      .slice(index)
      .filter((commit) => green.has(commit))
      .map((commit) => `sha-${short(commit)}`);
    const pending =
      regular === ""
        ? []
        : yield* applyBatch(regular, candidates, sha, work, cwd);
    const desktopResult = yield* Effect.result(
      Effect.gen(function* deployDesktop() {
        if (desktop === "") {
          return [];
        }
        if (!(yield* desktopWindowOpen)) {
          yield* deferDesktop;
          return [];
        }
        return yield* applyBatch(
          desktop,
          candidates,
          sha,
          work,
          cwd,
          desktopWindowOpen
        );
      })
    );
    if (desktopResult._tag === "Success") {
      pending.push(...desktopResult.success);
    }

    const results = yield* Effect.forEach(
      pending,
      ({ name, ns }) =>
        syncWorkload(ns, name, sha, cwd).pipe(
          Effect.catch((error) =>
            error instanceof ExitCode
              ? Effect.succeed(false)
              : err(`${String(error)}\n`).pipe(Effect.as(false))
          )
        ),
      { concurrency: "unbounded" }
    );
    if (desktopResult._tag === "Failure") {
      return yield* Effect.fail(desktopResult.failure);
    }
    if (results.includes(false)) {
      return yield* Effect.fail(new ExitCode(1));
    }
  });

runMain(
  import.meta.url,
  Effect.suspend(() => deployProgram())
);

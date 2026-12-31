import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const commit = /^[0-9a-f]{40}$/u;
const digest = /^sha256:[0-9a-f]{64}$/u;
const revisionAnnotation = "io.homelab.release.revision";
const digestsAnnotation = "io.homelab.release.digests";

const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const inspect = (ref: string, ...args: string[]) => {
  try {
    return run("docker", "buildx", "imagetools", "inspect", ...args, ref);
  } catch (error) {
    if (error instanceof Error && error.message.includes(`${ref}: not found`)) {
      return;
    }
    throw error;
  }
};

const readMap = (
  ops: string,
  sha: string
): Record<string, string> | undefined => {
  const raw = inspect(`${ops}:release-${sha}`, "--raw");
  if (!raw) {
    return undefined;
  }
  const { annotations } = JSON.parse(raw);
  const map = JSON.parse(annotations?.[digestsAnnotation] ?? "null");
  if (
    annotations?.[revisionAnnotation] !== sha ||
    !map ||
    typeof map !== "object" ||
    Array.isArray(map) ||
    !Object.values(map).every(
      (value) => typeof value === "string" && digest.test(value)
    )
  ) {
    throw new Error(`Invalid release digest map for ${sha}`);
  }
  return map;
};

const imageNames = (json: string | undefined): string[] => {
  const images: unknown = JSON.parse(json ?? "null");
  if (
    !Array.isArray(images) ||
    !images.every(({ name }) => /^[a-z0-9][a-z0-9/-]*$/u.test(name))
  ) {
    throw new Error("Invalid release image list");
  }
  return images.map(({ name }) => name);
};

const legacyLineage = (base: string) => {
  const runs: { event: string; headSha: string }[] = JSON.parse(
    run(
      "gh",
      "run",
      "list",
      "--workflow",
      "ci.yaml",
      "--branch",
      "main",
      "--status",
      "success",
      "--limit",
      "100",
      "--json",
      "event,headSha"
    )
  );
  const green = new Set(
    runs
      .filter(({ event }) =>
        ["push", "schedule", "workflow_dispatch"].includes(event)
      )
      .map(({ headSha }) => headSha)
  );
  return run("git", "rev-list", "--first-parent", "--max-count=100", base)
    .split("\n")
    .filter((sha) => green.has(sha));
};

const legacyDigest = (image: string, lineage: readonly string[]) => {
  for (const sha of lineage) {
    const found = inspect(
      `${image}:sha-${sha.slice(0, 7)}`,
      "--format",
      "{{.Manifest.Digest}}"
    );
    if (found !== undefined) {
      return found;
    }
  }
};

const bind = () => {
  const {
    GITHUB_REPOSITORY: repo,
    RELEASE_SHA: sha,
    RELEASE_BASE: base,
    RUNNER_TEMP: temp,
  } = process.env;
  if (
    !repo ||
    !/^[a-z0-9_-]+\/[a-z0-9_.-]+$/iu.test(repo) ||
    !sha ||
    !commit.test(sha) ||
    !temp ||
    (base && !commit.test(base))
  ) {
    throw new Error("Missing or invalid release context");
  }
  const root = `ghcr.io/${repo}`;
  const ops = `${root}/ops`;
  const selected = new Set(imageNames(process.env.IMAGES_JSON));
  const images = imageNames(process.env.ALL_IMAGES_JSON);
  if (
    !images.includes("ops") ||
    [...selected].some((name) => !images.includes(name))
  ) {
    throw new Error("Invalid managed image set");
  }
  const existing = base && readMap(ops, sha);
  if (existing) {
    if (!images.every((name) => Object.hasOwn(existing, `${root}/${name}`))) {
      throw new Error("Existing release map is incomplete");
    }
    return;
  }
  const inherited = base && readMap(ops, base);
  let lineage: string[] | undefined;
  const entries = images.map((name) => {
    const image = `${root}/${name}`;
    let pinned: string | undefined;
    if (selected.has(name)) {
      pinned = readFileSync(
        path.join(
          temp,
          "staged",
          `digest-${name.replaceAll("/", "-")}`,
          "digest"
        ),
        "utf-8"
      ).trim();
    } else if (inherited) {
      pinned = inherited[image];
    } else if (base) {
      const files = run(
        "git",
        "ls-tree",
        "--name-only",
        base,
        "--",
        "scripts/ci/release-digests.ts"
      );
      if (files) {
        throw new Error(`Missing digest map for release base ${base}`);
      }
      lineage ??= legacyLineage(base);
      pinned = legacyDigest(image, lineage);
    }
    if (!pinned || !digest.test(pinned)) {
      throw new Error(`Cannot bind ${image} for release ${sha}`);
    }
    return [image, pinned] as const;
  });
  const map = Object.fromEntries(entries);
  run(
    "docker",
    "buildx",
    "imagetools",
    "create",
    "--annotation",
    `index:${revisionAnnotation}=${sha}`,
    "--annotation",
    `index:${digestsAnnotation}=${JSON.stringify(map)}`,
    "--tag",
    `${ops}:release-${sha}`,
    `${ops}@${map[ops]}`
  );
};

bind();

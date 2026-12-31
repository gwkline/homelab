import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";

import {
  resolveReleaseBase,
  runImageScope,
  selectImages,
} from "./image-scope.ts";

it.effect(
  "release scope retries from the nearest successful release ancestor, not the last green CI",
  () => {
    const [head, failed, released, cutoff, legacy, unrelated] = [
      "a".repeat(40),
      "b".repeat(40),
      "c".repeat(40),
      "d".repeat(40),
      "e".repeat(40),
      "f".repeat(40),
    ] as const;
    const run = (displayTitle: string) => ({
      attempt: 1,
      conclusion: "success",
      databaseId: 10,
      displayTitle,
      status: "completed",
      updatedAt: "2026-06-01T00:00:00Z",
    });
    const exec = (command: string, args: string[]) => {
      if (command === "git") {
        return Effect.succeed(
          args[0] === "log"
            ? cutoff
            : [head, failed, released, cutoff, legacy].join("\n")
        );
      }
      expect(args).not.toContain("--status");
      expect(args).toContain("release.yaml");
      return Effect.succeed(
        JSON.stringify([
          run(`release ${unrelated}`),
          { ...run(`release ${head}`), conclusion: "", status: "in_progress" },
          run("ignored CI run"),
          run(`release ${failed}`),
          {
            ...run(`release ${failed}`),
            conclusion: "failure",
            updatedAt: "2026-06-01T01:00:00Z",
          },
          run(`release ${released}`),
        ])
      );
    };
    return Effect.gen(function* checkReleaseBase() {
      expect(yield* resolveReleaseBase(".", "push", exec)).toEqual({
        record: `release-${failed}-10-1`,
        sha: failed,
      });
    });
  }
);

const images = [
  {
    dir: "apps/a",
    dockerfile: `FROM node
COPY package.json bun.lock ./
COPY --chown=0:0 apps/a/package.json \\
  apps/a/main.ts /app/
COPY packages/process/src/ /app/process/
COPY --from=build /out /bin/`,
  },
  {
    dir: "apps/b",
    dockerfile: `FROM node
COPY package.json bun.lock ./
COPY apps/b/ /app/`,
  },
  { dir: "images/c", dockerfile: "FROM scratch" },
];

const dirs = (paths: string[] | null, before?: unknown, after?: unknown) =>
  selectImages(
    images,
    paths,
    (ref: string) => JSON.stringify(ref === "base" ? before : after) ?? ""
  ).map(({ dir }) => dir);

const captureScope = (
  cwd: string,
  args: readonly string[],
  output?: string
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return runImageScope(cwd, args, output).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(Console.Console, {
      ...console,
      log: (...values: unknown[]) => stdout.push(`${values.join(" ")}\n`),
      warn: (...values: unknown[]) => stderr.push(`${values.join(" ")}\n`),
    }),
    Effect.map(() => ({
      stderr: stderr.join(""),
      stdout: stdout.join(""),
    }))
  );
};

it("image scope follows context inputs rather than Dockerfile directories", () => {
  expect(dirs(["apps/a/tsconfig.json", "apps/b/main.test.ts"])).toStrictEqual(
    []
  );
  expect(dirs(["apps/a/main.ts"])).toStrictEqual(["apps/a"]);
  expect(dirs(["packages/process/src/live.ts"])).toStrictEqual(["apps/a"]);
  expect(dirs(["apps/b/new-module.ts"])).toStrictEqual(["apps/b"]);
  expect(dirs(["images/c/Dockerfile"])).toStrictEqual(["images/c"]);
  expect(dirs(["apps/b/Dockerfile.dockerignore"])).toStrictEqual(["apps/b"]);
  expect(dirs([".dockerignore"])).toStrictEqual(images.map(({ dir }) => dir));
  expect(dirs(null)).toStrictEqual(images.map(({ dir }) => dir));
});

it("ops image scope follows the deployer's compiled inputs", () => {
  const ops = {
    dir: "images/ops",
    dockerfile: readFileSync(
      new URL("../../images/ops/Dockerfile", import.meta.url),
      "utf-8"
    ),
  };
  const select = (file: string) => selectImages([ops], [file], () => "");

  expect(select("tools/apps-iac/src/durability.ts")).toStrictEqual([]);
  expect(select("tools/apps-iac/src/modules.ts")).toStrictEqual([]);
  expect(select("packages/domain/src/scheduling.ts")).toStrictEqual([ops]);
  expect(select("tools/apps-iac/src/deployer.ts")).toStrictEqual([ops]);
  expect(select("deploy/deployer/src/deploy.ts")).toStrictEqual([ops]);
  expect(select("packages/domain/package.json")).toStrictEqual([ops]);
  expect(select("packages/domain/src/fleet.ts")).toStrictEqual([ops]);
});

it("CI-only root scripts do not invalidate dependency installs", () => {
  const before = { dependencies: { foo: "1.0.0" }, scripts: { test: "old" } };
  const after = {
    ...before,
    scripts: { test: "new", "test:ci": "node --test" },
  };
  expect(dirs(["package.json"], before, after)).toStrictEqual([]);
  expect(
    dirs(["package.json"], before, {
      ...after,
      dependencies: { foo: "2.0.0" },
    })
  ).toStrictEqual(["apps/a", "apps/b"]);
  expect(dirs(["package.json"], undefined, after)).toStrictEqual([
    "apps/a",
    "apps/b",
  ]);
});

it("scope workspace-only lock changes to copied manifests, not shared resolutions", () => {
  const before = {
    lockfileVersion: 2,
    packages: { foo: ["foo@1.0.0"] },
    workspaces: { "": {}, "apps/a": { dependencies: { foo: "1.0.0" } } },
  };
  const after = {
    ...before,
    workspaces: { ...before.workspaces, "apps/a": { dependencies: {} } },
  };
  const all = ["apps/a", "apps/b"];
  expect(dirs(["bun.lock"], before, after)).toStrictEqual(["apps/a"]);
  expect(
    dirs(["bun.lock"], before, {
      ...after,
      packages: { foo: ["foo@2.0.0"] },
    })
  ).toStrictEqual(all);
  expect(
    dirs(["bun.lock"], before, {
      ...after,
      workspaces: { ...after.workspaces, "": { name: "root" } },
    })
  ).toStrictEqual(all);
  expect(
    dirs(["bun.lock"], before, {
      ...after,
      workspaces: { ...after.workspaces, "apps/new": {} },
    })
  ).toStrictEqual(all);
});

it("reads bun.lock with its trailing commas", () => {
  const lock = (version: string) =>
    `{"lockfileVersion": 2, "workspaces": {"apps/a": {"version": "${version}",},}, "packages": {},}`;
  expect(
    selectImages(images, ["bun.lock"], (ref) =>
      lock(ref === "base" ? "1" : "2")
    ).map(({ dir }) => dir)
  ).toStrictEqual(["apps/a"]);
});

it("unrecognized context sources stay conservative", () => {
  const wildcard = {
    dir: "apps/wildcard",
    dockerfile: "COPY packages/* /app/",
  };
  const bind = {
    dir: "apps/bind",
    dockerfile: "RUN --mount=type=bind,source=data,target=/data cat /data",
  };
  expect(selectImages([wildcard, bind], ["data"], () => "")).toStrictEqual([
    wildcard,
    bind,
  ]);
});

it.live(
  "image scope CLI selects changed inputs, handles an empty diff and falls back when Git fails",
  (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "image-scope-test-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, stdio: "pipe" });
    const commit = (message: string) =>
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        message
      );
    git("init", "-q");
    for (const dir of ["apps/a", "images/b"]) {
      mkdirSync(path.join(cwd, dir), { recursive: true });
      writeFileSync(
        path.join(cwd, dir, "Dockerfile"),
        `COPY ${dir}/input /app/`
      );
      writeFileSync(path.join(cwd, dir, "input"), "before");
    }
    git("add", "apps/a", "images/b");
    commit("base");
    writeFileSync(path.join(cwd, "apps/a/input"), "after");
    git("add", "apps/a/input");
    commit("change");

    const run = (base: string) =>
      captureScope(cwd, [base]).pipe(
        Effect.map((result) => ({
          images: JSON.parse(result.stdout) as unknown,
          warning: result.stderr,
        }))
      );
    const a = { dir: "apps/a", name: "a" };
    const b = { dir: "images/b", name: "b" };
    return Effect.gen(function* assertSelection() {
      expect(yield* run("HEAD~1")).toStrictEqual({ images: [a], warning: "" });
      expect(yield* run("HEAD")).toStrictEqual({ images: [], warning: "" });
      expect(yield* run("")).toStrictEqual({ images: [a, b], warning: "" });
      expect(yield* run("missing-ref")).toStrictEqual({
        images: [a, b],
        warning: "Base diff unavailable; rebuilding all images\n",
      });
    });
  },
  30_000
);

it.live(
  "image CLI preserves JSON stdout and appends only selected GitHub outputs",
  (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "image-scope-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf-8" });
    git("init", "--quiet");
    mkdirSync(path.join(cwd, "apps", "example"), { recursive: true });
    writeFileSync(
      path.join(cwd, "apps", "example", "Dockerfile"),
      "FROM scratch\n"
    );
    git("add", "apps");
    const commit = (message: string) =>
      git(
        "-c",
        "user.name=Image Scope Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--quiet",
        "-m",
        message
      );
    commit("image");
    const base = git("rev-parse", "HEAD").trim();
    const output = path.join(cwd, "github-output");
    const run = (...args: string[]) =>
      captureScope(cwd, args, output).pipe(
        Effect.map((result) => result.stdout)
      );
    const all = '[{"dir":"apps/example","name":"example"}]';
    return Effect.gen(function* assertOutput() {
      writeFileSync(output, "previous=value\n");
      expect(yield* run()).toBe(`${all}\n`);
      expect(readFileSync(output, "utf-8")).toBe("previous=value\n");
      expect(yield* run("--github-output", base)).toBe("[]\n");
      expect(readFileSync(output, "utf-8")).toBe("previous=value\nimages=[]\n");
      writeFileSync(path.join(cwd, "renovate.json"), "{}\n");
      git("add", "renovate.json");
      commit("renovate");
      expect(yield* run("--github-output", base)).toBe("[]\n");
      expect(yield* run("--github-output", "")).toBe(`${all}\n`);
      expect(yield* run("--github-output", "0".repeat(40))).toBe(`${all}\n`);
      expect(readFileSync(output, "utf-8")).toBe(
        `previous=value\nimages=[]\nimages=[]\nimages=${all}\nimages=${all}\n`
      );
    });
  },
  30_000
);

it("image scope CLI exits nonzero with no GitHub output path", () => {
  const missingOutput = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "image-scope.ts"), "--github-output"],
    {
      encoding: "utf-8",
      env: { ...process.env, GITHUB_OUTPUT: "" },
    }
  );
  expect(missingOutput.status).toBe(1);
  expect(missingOutput.stdout + missingOutput.stderr).toMatch(
    /GITHUB_OUTPUT is required/u
  );
});

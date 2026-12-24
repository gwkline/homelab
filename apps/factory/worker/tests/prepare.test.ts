import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  checkedFixtureCommand,
  runFixtureCommand,
} from "../../test-fixture-process.ts";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const prepare = fileURLToPath(new URL("../prepare", import.meta.url));
const remote = "https://github.com/example/fixture.git";

it.live(
  "prepare clones and reuses an isolated checkout, honors repair refs, and fails closed",
  () =>
    Effect.gen(function* prepareScenarios() {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "factory-prepare-",
      });
      const origin = path.join(root, "origin");
      const work = path.join(root, "workspace with spaces");
      const home = path.join(root, "home");
      const clone = path.join(work, "repo");
      const cloneUrl = pathToFileURL(origin).href;
      const skillsSync = path.join(root, "skills-sync.mjs");
      const skill = "category/example/SKILL.md";
      const env = {
        FACTORY_REPO: "example/fixture",
        CLONE_URL: cloneUrl,
        WORK_DIR: work,
        SKILLS_REF: "",
        HOME: home,
        SKILLS_SYNC_BIN: skillsSync,
      };
      const git = (args: readonly string[], cwd = origin) =>
        checkedFixtureCommand("git", args, { cwd, env });

      yield* fs.makeDirectory(home);
      yield* git(["init", "-qb", "main", origin], root);
      yield* git(["config", "user.email", "fixture@localhost"]);
      yield* git(["config", "user.name", "fixture"]);
      yield* fs.makeDirectory(
        path.join(origin, "skills", path.dirname(skill)),
        { recursive: true }
      );
      yield* fs.writeFileString(
        path.join(origin, "skills", skill),
        "# Example\n"
      );
      yield* git(["add", "skills"]);
      yield* git(["commit", "-qm", "main"]);
      yield* git(["switch", "-qc", "repair"]);
      yield* git(["commit", "-qm", "repair", "--allow-empty"]);
      const repair = (yield* git(["rev-parse", "HEAD"])).trim();
      yield* git(["switch", "-q", "main"]);

      const run = Effect.fnUntraced(function* run(
        code: number,
        extra: Record<string, string> = {},
        throughSh = false
      ) {
        const result = yield* runFixtureCommand(
          throughSh ? "sh" : prepare,
          throughSh ? [prepare] : [],
          { env: { ...env, ...extra } }
        );
        expect(result.code, result.output).toBe(code);
        return result.output;
      });

      yield* run(0);
      expect((yield* git(["config", "remote.origin.url"], clone)).trim()).toBe(
        remote
      );
      expect((yield* git(["branch", "--show-current"], clone)).trim()).toBe(
        "main"
      );

      const missingUrl = pathToFileURL(path.join(root, "missing")).href;
      yield* run(0, { CLONE_URL: missingUrl }, true);
      const localRemote = {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${cloneUrl}.insteadOf`,
        GIT_CONFIG_VALUE_0: remote,
      };
      yield* run(0, { ...localRemote, FACTORY_CLONE_REF: "repair" });
      expect((yield* git(["rev-parse", "HEAD"], clone)).trim()).toBe(repair);
      yield* run(78, { ...localRemote, FACTORY_CLONE_REF: "missing" });

      const linkedWork = path.join(root, "linked-work");
      const linkedRepo = path.join(root, "linked-repo");
      const linkedGit = path.join(root, "linked-git");
      yield* fs.symlink(work, linkedWork);
      yield* run(78, { WORK_DIR: linkedWork });
      yield* fs.makeDirectory(linkedRepo);
      yield* fs.makeDirectory(path.join(linkedGit, "repo"), {
        recursive: true,
      });
      yield* fs.symlink(clone, path.join(linkedRepo, "repo"));
      yield* fs.symlink(
        path.join(clone, ".git"),
        path.join(linkedGit, "repo/.git")
      );
      yield* run(78, { WORK_DIR: linkedRepo });
      yield* run(78, { WORK_DIR: linkedGit });
      expect((yield* git(["rev-parse", "HEAD"], clone)).trim()).toBe(repair);

      yield* checkedFixtureCommand(
        path.join(repo, "node_modules/.bin/esbuild"),
        [
          "tools/skills/src/main.ts",
          "--bundle",
          "--platform=node",
          "--target=node24",
          "--format=esm",
          `--outfile=${skillsSync}`,
        ],
        { cwd: repo }
      );

      const skillsTarget = path.join(work, "skills-generated");
      const skills = {
        SKILLS_REF: "main",
        SKILLS_TARGET: skillsTarget,
        SKILLS_STATUS_FILE: path.join(root, "skills-status.json"),
        SKILLS_REPO_URL: cloneUrl,
        SKILLS_WORKDIR: path.join(root, "skills-checkout"),
      };
      expect(yield* fs.exists(skillsTarget)).toBe(false);
      yield* run(0, { ...skills, SKILLS_ALLOWLIST: "category/example" });
      const installedSkill = path.join(skillsTarget, skill);
      expect((yield* fs.stat(installedSkill)).type).toBe("File");
      expect(
        yield* run(78, { ...skills, SKILLS_ALLOWLIST: "category/missing" })
      ).toContain("private skills sync failed (allowlisted skill missing");
      expect((yield* fs.stat(installedSkill)).type).toBe("File");

      yield* run(78, { FACTORY_REPO: "invalid" });
      yield* run(1, {
        WORK_DIR: path.join(root, "failed-clone"),
        CLONE_URL: missingUrl,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  30_000
);

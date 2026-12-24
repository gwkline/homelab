import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { allowsManualRun } from "@homelab/domain/cronjob";
import { expect, test } from "vitest";
import { parseAllDocuments } from "yaml";

const root = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf-8");

test("shimmed CLI ticks publish, repair and park against a real local Git origin", () => {
  const output = execFileSync(
    "sh",
    [fileURLToPath(new URL("tick-fixture.sh", import.meta.url))],
    {
      encoding: "utf-8",
      timeout: 45_000,
    }
  );
  expect(output.match(/^PASS:/gmu)).toHaveLength(11);
}, 50_000);

test("the image ships the Git path used by the publisher", () => {
  expect(read("apps/factory/orchestrator/tick.ts")).toContain('"/usr/bin/git"');
  expect(read("apps/factory/orchestrator/Dockerfile")).toContain(
    "ln -s /usr/bin/git /usr/local/bin/git"
  );
  expect(
    execFileSync("/usr/bin/git", ["--version"], { encoding: "utf-8" })
  ).toMatch(/^git version /u);
});

test("both repository CronJobs inherit the same tick image entrypoint", () => {
  for (const [suffix, repo] of [
    ["", "homelab"],
    ["-launchpad", "launchpad"],
  ]) {
    const manifest = parseAllDocuments(
      read(`deploy/factory/base/orchestrator${suffix}-cronjob.yaml`)
    )[0]?.toJS();
    const [container] = manifest.spec.jobTemplate.spec.template.spec.containers;
    expect(allowsManualRun(manifest.spec.jobTemplate)).toBe(false);
    expect(container.command).toBeUndefined();
    expect(container.args).toBeUndefined();
    expect(container.image).toBe(
      "ghcr.io/gwkline/homelab/factory/orchestrator:latest"
    );
    expect(container.env).toContainEqual({
      name: "FACTORY_REPO",
      value: `gwkline/${repo}`,
    });
  }
});

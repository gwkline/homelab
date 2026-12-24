import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const sha = /^[a-f0-9]{40}$/u;
const launch = [
  "--input-type=module",
  "--eval",
  'import { Effect } from "effect"; import { securityEntrypoint } from "./entrypoint.ts"; await Effect.runPromise(securityEntrypoint(JSON.parse(process.env.FIXTURE_PATHS)));',
];

let root: string;
let bin: string;
let repo: string;
let paths: { brief: string; out: string; prepare: string; work: string };

const gitPath = execFileSync("which", ["git"], { encoding: "utf-8" }).trim();
const git = (...args: string[]) =>
  execFileSync(gitPath, args, { cwd: repo, encoding: "utf-8" }).trim();
const reportFile = (name: string) => path.join(paths.out, name);
const artifact = (output: string, name: string) =>
  Buffer.from(
    output.split(`---${name}_B64_BEGIN---\n`)[1]?.split("\n")[0] ?? "",
    "base64"
  );
const read = (name: string) => readFileSync(reportFile(name), "utf-8");

const brief = {
  run_id: "run-12",
  repository: "owner/repo",
  issue: { number: 12, title: "défensive sweep", body: "opencode" },
};

const installScanner = (name: string) => {
  writeFileSync(
    path.join(bin, name),
    [
      "#!/bin/sh",
      'test -z "${GH_TOKEN+x}${GITHUB_TOKEN+x}" || exit 97',
      'printf "%s %s\\n" "${0##*/}" "$*" >> "$FIXTURE_CALLS"',
      'printf "stdout: %s\\n" "${0##*/}"',
      'printf "stderr: %s\\n" "${0##*/}" >&2',
      'if [ "${0##*/}" = gitleaks ]; then',
      '  i=3; while [ "$i" -le 301 ]; do printf "line %s\\n" "$i"; i=$((i+1)); done',
      "fi",
      "exit 9",
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
};

const run = (overrides: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, launch, {
    cwd: new URL("..", import.meta.url),
    encoding: "utf-8",
    env: {
      PATH: bin,
      FIXTURE_PATHS: JSON.stringify(paths),
      FIXTURE_CALLS: path.join(root, "calls"),
      GH_TOKEN: "fixture-only",
      GITHUB_TOKEN: "fixture-only",
      ...overrides,
    },
    timeout: 10_000,
  });

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "factory-security-"));
  bin = path.join(root, "bin");
  paths = {
    brief: path.join(root, "task", "brief.json"),
    out: path.join(root, "out"),
    prepare: path.join(root, "prepare"),
    work: path.join(root, "work"),
  };
  repo = path.join(paths.work, "repo");
  for (const dir of [bin, repo, path.dirname(paths.brief), paths.out]) {
    mkdirSync(dir, { recursive: true });
  }
  git("init", "--quiet");
  writeFileSync(path.join(repo, "content"), "original\n");
  git("add", "content");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "initial"
  );
  symlinkSync("/bin/sh", path.join(bin, "sh"));
  symlinkSync("/usr/bin/head", path.join(bin, "head"));
  symlinkSync("/usr/bin/mv", path.join(bin, "mv"));
  writeFileSync(
    path.join(bin, "git"),
    [
      "#!/bin/sh",
      'test -z "${GH_TOKEN+x}${GITHUB_TOKEN+x}" || exit 97',
      'if [ "$1" = diff ] && [ "${BREAK_DIFF:-}" = 1 ]; then exit 2; fi',
      `exec "${gitPath}" "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  for (const name of ["gitleaks", "shellcheck", "hadolint", "kubectl"]) {
    installScanner(name);
  }
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("factory security entrypoint", () => {
  it("passes the intended gitleaks and hadolint arguments in scanner order", () => {
    installScanner("semgrep");
    installScanner("trivy");
    writeFileSync(paths.brief, JSON.stringify(brief));
    const result = run();

    expect(result.status, result.stderr).toBe(0);
    expect(
      readFileSync(path.join(root, "calls"), "utf-8").trimEnd().split("\n")
    ).toEqual([
      "gitleaks detect --no-git --source . --verbose --redact",
      "shellcheck apps/factory/security/entrypoint.sh apps/factory/orchestrator/run.sh apps/factory/worker/entrypoint.sh",
      "hadolint apps/factory/security/Dockerfile",
      "hadolint apps/factory/worker/Dockerfile",
      "hadolint apps/factory/orchestrator/Dockerfile",
      "kubectl kustomize deploy/factory/base",
      "semgrep --config p/ci --error --timeout 120",
      "trivy fs --severity HIGH,CRITICAL --ignore-unfixed --format table .",
    ]);
  });

  it("caps merged streams and emits the retained report-only artifacts", () => {
    installScanner("semgrep");
    installScanner("trivy");
    writeFileSync(paths.brief, JSON.stringify(brief));
    const result = run({ FACTORY_BRIEF_B64: "ignored because mounted" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "[security] run=run-12 repo=owner/repo issue=#12 mode=per-issue"
    );

    const md = read("report.md");
    expect(md).toContain(
      "# Factory Security Report — owner/repo #12: défensive sweep\n"
    );
    expect(md).toContain("_Harness tag (for triage): ");
    expect(md).toContain("stdout: gitleaks\nstderr: gitleaks\nline 3\n");
    expect(md).toContain("line 300\ngitleaks exit 0\n");
    expect(md).not.toContain("line 301");
    expect(md).toContain(
      "hadolint worker:\nstdout: hadolint\nstderr: hadolint\nhadolint orchestrator:"
    );
    expect(md).toContain("semgrep exit 0");
    expect(md).toContain("trivy exit 0");
    expect(JSON.parse(read("report.json"))).toEqual({
      success: true,
      summary: [...md].slice(0, 500).join("").replaceAll("\n", " "),
      tests: "report-only",
      base_sha: expect.stringMatching(sha),
      mode: "security",
    });
    expect(read("patch.diff")).toBe("");
    expect(artifact(result.stdout, "PATCH")).toEqual(
      readFileSync(reportFile("patch.diff"))
    );
    expect(artifact(result.stdout, "REPORT")).toEqual(
      readFileSync(reportFile("report.json"))
    );
    expect(artifact(result.stdout, "REPORT_MD")).toEqual(
      readFileSync(reportFile("report.md"))
    );
  });

  it("synthesizes a nightly brief, skips missing optional tools, and retains an existing patch on a clean tree", () => {
    writeFileSync(reportFile("patch.diff"), "prior patch\n");
    const result = run({
      FACTORY_REPO: "owner/repo",
      FACTORY_SECURITY_MODE: "nightly",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "[security] synthesized nightly brief: repo=owner/repo"
    );
    expect(JSON.parse(readFileSync(paths.brief, "utf-8"))).toEqual({
      run_id: expect.stringMatching(/^nightly-\d+$/u),
      repository: "owner/repo",
      issue: { number: 0, title: "nightly sweep", body: "" },
    });
    const md = read("report.md");
    expect(md).toContain("mode `nightly`");
    expect(md).not.toContain("- Issue:");
    expect(md).toContain("### semgrep (SAST, p/ci) — skipped (not installed)");
    expect(md).not.toContain("### trivy");
    expect(read("patch.diff")).toBe("prior patch\n");
    expect(artifact(result.stdout, "PATCH").toString()).toBe("prior patch\n");
  });

  it("materializes a base64 brief, uses its repo for prepare, and emits git's binary patch", () => {
    const encoded = Buffer.from(JSON.stringify(brief)).toString("base64");
    writeFileSync(path.join(repo, "content"), "changed\0binary");
    const expectedPatch = git("diff", "--binary");
    renameSync(repo, path.join(paths.work, "ready"));
    writeFileSync(
      paths.prepare,
      [
        "#!/bin/sh",
        'test "$FACTORY_REPO" = owner/repo && test "$GH_TOKEN" = fixture-only || exit 78',
        'exec mv "$WORK_DIR/ready" "$WORK_DIR/repo"',
        "",
      ].join("\n")
    );

    const result = run({
      FACTORY_BRIEF_B64: encoded,
      FACTORY_REPO: "not/the-brief",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(paths.brief, "utf-8")).toBe(JSON.stringify(brief));
    expect(read("patch.diff").trimEnd()).toBe(expectedPatch);
    expect(read("patch.diff")).toContain("GIT binary patch");
    expect(artifact(result.stdout, "PATCH")).toEqual(
      readFileSync(reportFile("patch.diff"))
    );
  });

  it("accepts raw JSON and forces issue zero to nightly while retaining diff's fail-open behavior", () => {
    const text = JSON.stringify({ ...brief, issue: { number: 0 } });
    writeFileSync(reportFile("patch.diff"), "prior patch\n");

    const result = run({ FACTORY_BRIEF_B64: text, BREAK_DIFF: "1" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("issue=#0 mode=nightly");
    expect(readFileSync(paths.brief, "utf-8")).toBe(text);
    expect(read("patch.diff")).toBe("");
  });

  it("fails closed before scanning on a missing or invalid brief, prepare rejection, or invalid HEAD", () => {
    const missing = run();
    expect(missing.status).toBe(78);
    expect(missing.stderr).toContain(`FATAL: no ${paths.brief}`);

    const invalid = run({ FACTORY_BRIEF_B64: "not json" });
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("the run brief is invalid");
    writeFileSync(paths.brief, JSON.stringify(brief));
    writeFileSync(reportFile("report.md"), "prior report\n");

    rmSync(repo, { recursive: true });
    writeFileSync(paths.prepare, "#!/bin/sh\nexit 78\n");
    const rejected = run();
    expect(rejected.status).toBe(78);
    expect(rejected.stderr).toContain("prepare exited with code 78");

    mkdirSync(path.join(repo, ".git"), { recursive: true });
    const head = run();
    expect(head.status).toBe(128);
    expect(head.stderr).toContain("git rev-parse HEAD failed");
    expect(head.stdout).not.toContain("[security] gitleaks");
    expect(read("report.md")).toBe("prior report\n");
  });
});

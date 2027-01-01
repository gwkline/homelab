import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const trial = path.resolve(import.meta.dirname, "../../deploy/hermes/trial");
const config = { model: { provider: "openai-codex" } };
const auth = { active_provider: "openai-codex" };
const manifest = {
  cutover_id: "synthetic-cutover",
  legacy_consumers_stopped: true,
  profiles: {},
  version: 1,
};

let volume: string;
let state: string;
let homelab: string;
let manifestPath: string;

const write = (file: string, value: unknown) =>
  writeFileSync(file, JSON.stringify(value));

const check = (
  args = [
    "--activation-manifest",
    manifestPath,
    "--expected-cutover-id",
    manifest.cutover_id,
  ]
) =>
  spawnSync(
    "python3",
    [path.join(trial, "desktop/check-rehearsal.py"), state, ...args],
    { encoding: "utf-8" }
  );

const reject = (stderr: string) =>
  expect(check()).toMatchObject({ status: 1, stderr: `${stderr}\n` });

beforeEach(() => {
  volume = mkdtempSync(path.join(tmpdir(), "hermes-activation-"));
  state = path.join(volume, "state");
  homelab = path.join(state, "profiles", "homelab");
  manifestPath = path.join(volume, ".hermes-activation.json");
  mkdirSync(homelab, { recursive: true });
  write(path.join(state, "config.yaml"), config);
  write(path.join(homelab, "config.yaml"), config);
  write(path.join(state, "auth.json"), auth);
  write(manifestPath, manifest);
});

afterEach(() => {
  rmSync(volume, { force: true, recursive: true });
});

it("binds activation in the single-replica Deployment without opting in the base", () => {
  const render = (overlay: string) => {
    const rendered = execFileSync(
      "kubectl",
      ["kustomize", path.join(trial, overlay)],
      {
        encoding: "utf-8",
        env: { ...process.env, KUBECONFIG: "/dev/null" },
      }
    );
    const documents = parseAllDocuments(rendered);
    expect(documents.flatMap((document) => document.errors)).toStrictEqual([]);
    const bindings = documents
      .map(
        (document) =>
          document.toJS() as { kind: string; metadata: { name: string } }
      )
      .filter(
        (resource) =>
          resource.kind === "ConfigMap" &&
          resource.metadata.name === "hermes-desktop-activation"
      );
    expect(bindings).toStrictEqual(
      overlay === "desktop"
        ? []
        : [
            {
              apiVersion: "v1",
              kind: "ConfigMap",
              metadata: {
                name: "hermes-desktop-activation",
                namespace: "hermes-desktop",
              },
              immutable: true,
              data: { cutover_id: "desktop-7783afd" },
            },
          ]
    );
    return documents
      .map(
        (document) =>
          document.toJS() as {
            kind: string;
            metadata: { name: string; namespace: string };
            spec: {
              template: {
                spec: { initContainers: { args: string[]; env: unknown[] }[] };
              };
            };
          }
      )
      .find(({ kind }) => kind === "Deployment");
  };
  const base = render("desktop");
  const activated = render("desktop-activated");
  const baseInit = base?.spec.template.spec.initContainers[0];
  const activatedInit = activated?.spec.template.spec.initContainers[0];
  const baseArgs = baseInit?.args;
  const activatedArgs = activatedInit?.args;
  expect(activated).toMatchObject({
    metadata: { name: "hermes-desktop", namespace: "hermes-desktop" },
    spec: { replicas: 1, strategy: { type: "Recreate" } },
  });
  const paidRefs = ["default", "homelab"].flatMap((profile) =>
    ["openrouter", "anthropic", "openai"].map((provider) => {
      const key = `${provider.toUpperCase()}_API_KEY`;
      return {
        name: `${profile.toUpperCase()}_${key}`,
        valueFrom: {
          secretKeyRef: {
            name: `hermes-${profile}-${provider}`,
            key,
            optional: true,
          },
        },
      };
    })
  );
  expect(activatedInit?.env.slice(0, 8)).toStrictEqual([
    ...paidRefs.slice(0, 3),
    baseInit?.env[0],
    ...paidRefs.slice(3),
    baseInit?.env[1],
  ]);
  expect(activatedInit?.env.slice(8, 19)).toStrictEqual(
    baseInit?.env.slice(2, 13)
  );
  expect(activatedInit?.env.slice(20)).toStrictEqual(baseInit?.env.slice(13));
  const preflight = "python /bootstrap/check-rehearsal.py /volume/state";
  const bootstrap = "exec python /bootstrap/profile-env.py /profile-env";
  expect(baseArgs?.[0]).toContain(`${preflight}\n${bootstrap}`);
  expect(baseArgs?.[0]).not.toContain("--activation-manifest");
  expect(JSON.stringify(baseInit?.env)).not.toContain(
    "HERMES_ACTIVATION_CUTOVER_ID"
  );
  expect(activatedInit?.env[19]).toStrictEqual({
    name: "HERMES_ACTIVATION_CUTOVER_ID",
    valueFrom: {
      configMapKeyRef: {
        key: "cutover_id",
        name: "hermes-desktop-activation",
        optional: true,
      },
    },
  });
  const cutoverArg = `--expected-cutover-id "\${HERMES_ACTIVATION_CUTOVER_ID:-}"`;
  expect(activatedArgs?.[0]).toBe(
    baseArgs?.[0]
      ?.trimEnd()
      .replace(
        `${preflight}\n${bootstrap}`,
        `${preflight} --activation-manifest /volume/.hermes-activation.json ${cutoverArg}\n${bootstrap}`
      )
  );
});

it("accepts empty permissions and leaves an unreviewed job blocked", () => {
  expect(check()).toMatchObject({ status: 0, stderr: "" });
  write(path.join(state, "jobs.json"), [{ enabled: true, id: "not-reviewed" }]);
  reject("default/jobs.json: active cron jobs must have a reviewed ID");
});

it("blocks activation on restart when rollback revoked the cutover binding", () => {
  write(path.join(state, "jobs.json"), [{ enabled: true, id: "reviewed" }]);
  write(manifestPath, {
    ...manifest,
    profiles: { default: { allow_active_cron_ids: ["reviewed"] } },
  });
  expect(check(["--activation-manifest", manifestPath])).toMatchObject({
    status: 1,
    stderr:
      "activation: --expected-cutover-id must be a non-empty trimmed string\n",
  });
  for (const id of ["", "   ", " synthetic-cutover "]) {
    expect(
      check([
        "--activation-manifest",
        manifestPath,
        "--expected-cutover-id",
        id,
      ])
    ).toMatchObject({
      status: 1,
      stderr:
        "activation: --expected-cutover-id must be a non-empty trimmed string\n",
    });
  }
  expect(
    check([
      "--activation-manifest",
      manifestPath,
      "--expected-cutover-id",
      "new-cutover",
    ])
  ).toMatchObject({
    status: 1,
    stderr:
      "activation: manifest cutover_id does not match the expected cutover\n",
  });
  expect(check()).toMatchObject({ status: 0, stderr: "" });
});

it.each(["   ", " job-1 "])(
  "rejects an untrimmed allowlisted cron ID %j",
  (id) => {
    write(manifestPath, {
      ...manifest,
      profiles: { default: { allow_active_cron_ids: [id] } },
    });
    reject(
      "activation/.hermes-activation.json: allow_active_cron_ids must be a list of unique non-empty trimmed strings"
    );
  }
);

it("rejects missing and symlinked manifests", () => {
  rmSync(manifestPath);
  reject(
    "activation/.hermes-activation.json: missing required file or directory"
  );
  const target = path.join(volume, "manifest.json");
  write(target, manifest);
  symlinkSync(target, manifestPath);
  reject(
    "activation/.hermes-activation.json: expected a regular path, not a symlink or special file"
  );
});

it.each([
  ["{", "invalid JSON"],
  ['{"version":1,"version":1}', "expected unique string keys"],
  [
    JSON.stringify({ ...manifest, version: 2 }),
    "activation manifest version must be integer 1",
  ],
  [
    JSON.stringify({ ...manifest, version: true }),
    "activation manifest version must be integer 1",
  ],
  [
    JSON.stringify({ ...manifest, legacy_consumers_stopped: false }),
    "legacy_consumers_stopped must be true",
  ],
  [
    JSON.stringify({ ...manifest, cutover_id: "" }),
    "cutover_id must be a non-empty trimmed string",
  ],
  [
    JSON.stringify({ ...manifest, cutover_id: " untrimmed" }),
    "cutover_id must be a non-empty trimmed string",
  ],
  [
    JSON.stringify({ ...manifest, profiles: { extra: {} } }),
    "activation profiles may contain only default and homelab",
  ],
  [
    JSON.stringify({ ...manifest, extra: true }),
    "expected activation manifest fields: version, cutover_id, legacy_consumers_stopped, profiles",
  ],
  [
    JSON.stringify({ ...manifest, profiles: { default: { extra: true } } }),
    "unexpected activation profile fields",
  ],
  [
    JSON.stringify({
      ...manifest,
      profiles: { default: { allow_active_cron_ids: ["same", "same"] } },
    }),
    "allow_active_cron_ids must be a list of unique non-empty trimmed strings",
  ],
  [
    JSON.stringify({
      ...manifest,
      profiles: { default: { allow_active_cron_ids: [""] } },
    }),
    "allow_active_cron_ids must be a list of unique non-empty trimmed strings",
  ],
  [
    JSON.stringify({
      ...manifest,
      profiles: { default: { allow_mcp_tokens: "true" } },
    }),
    "allow_mcp_tokens must be boolean",
  ],
])("rejects malformed manifest %s", (contents, message) => {
  writeFileSync(manifestPath, contents);
  reject(`activation/.hermes-activation.json: ${message}`);
});

it("revalidates reviewed active cron jobs on restart without altering state", () => {
  const cron = path.join(state, "cron");
  mkdirSync(cron);
  const jobs = path.join(cron, "jobs.json");
  const otherJobs = path.join(homelab, "jobs.json");
  write(jobs, { jobs: [{ enabled: true, id: "reviewed-default" }] });
  write(otherJobs, [{ enabled: true, id: "reviewed-homelab" }]);
  write(manifestPath, {
    ...manifest,
    profiles: {
      default: { allow_active_cron_ids: ["reviewed-default"] },
      homelab: { allow_active_cron_ids: ["reviewed-homelab"] },
    },
  });
  const files = [jobs, otherJobs, manifestPath];
  const contents = () => files.map((file) => readFileSync(file, "utf-8"));
  const before = contents();
  expect(check()).toMatchObject({ status: 0, stderr: "" });
  expect(check()).toMatchObject({ status: 0, stderr: "" });
  expect(contents()).toStrictEqual(before);
  expect(check([])).toMatchObject({
    status: 1,
    stderr:
      "default/cron/jobs.json: cron jobs must be explicitly paused or disabled\n",
  });
  write(jobs, [{ enabled: true }]);
  reject("default/cron/jobs.json: active cron jobs must have a reviewed ID");
  write(jobs, [{ enabled: true, id: "reviewed-homelab" }]);
  reject("default/cron/jobs.json: active cron jobs must have a reviewed ID");
});

it("rejects duplicate IDs within a profile even if paused, and active duplicates across profiles", () => {
  const cron = path.join(state, "cron");
  mkdirSync(cron);
  write(path.join(cron, "jobs.json"), [{ enabled: false, id: "shared" }]);
  write(path.join(state, "jobs.json"), [{ enabled: false, id: "shared" }]);
  reject("default/jobs.json: duplicate cron job ID within profile");

  rmSync(path.join(cron, "jobs.json"));
  write(path.join(state, "jobs.json"), [{ enabled: true, id: "shared" }]);
  write(path.join(homelab, "jobs.json"), [{ enabled: true, id: "shared" }]);
  write(manifestPath, {
    ...manifest,
    profiles: {
      default: { allow_active_cron_ids: ["shared"] },
      homelab: { allow_active_cron_ids: ["shared"] },
    },
  });
  reject("homelab/jobs.json: duplicate active cron job ID across profiles");
});

it("allows only the reviewed profile's regular top-level MCP directory", () => {
  const store = path.join(homelab, "mcp-tokens");
  write(manifestPath, {
    ...manifest,
    profiles: {
      default: { allow_mcp_tokens: false },
      homelab: { allow_mcp_tokens: true },
    },
  });
  writeFileSync(store, "synthetic");
  reject("homelab: mcp-tokens must be a regular directory");
  rmSync(store);
  mkdirSync(store);
  writeFileSync(path.join(store, "fixture"), "synthetic");
  expect(check()).toMatchObject({ status: 0, stderr: "" });

  const otherStore = path.join(state, "mcp-tokens");
  writeFileSync(otherStore, "synthetic");
  reject("default: mcp-tokens credential stores are not allowed");
  rmSync(otherStore);

  const nested = path.join(homelab, "nested");
  mkdirSync(nested);
  mkdirSync(path.join(nested, "mcp-tokens"));
  reject("homelab: mcp-tokens credential stores are not allowed");
  rmSync(nested, { recursive: true });

  symlinkSync("fixture", path.join(store, "link"));
  reject("homelab: symlinks are not allowed inside mcp-tokens");
  rmSync(store, { recursive: true });
  symlinkSync("cron", store);
  mkdirSync(path.join(homelab, "cron"));
  reject("homelab: mcp-tokens must be a regular directory");
});

it("preserves the subscription, platform, auth, database and profile gates", () => {
  const configPath = path.join(state, "config.yaml");
  write(configPath, { ...config, openai_api_key: "synthetic" });
  reject("default/config.yaml: paid provider API key fields are not allowed");
  write(configPath, { ...config, workspace: "/Users/fixture/hermes" });
  reject("default/config.yaml: macOS paths are not allowed");
  write(configPath, config);
  const homelabAuth = path.join(homelab, "auth.json");
  write(homelabAuth, auth);
  reject("default and homelab auth.json must have distinct contents");
  rmSync(homelabAuth);
  const database = path.join(homelab, "state.db");
  writeFileSync(database, "not a SQLite database");
  reject("homelab/state.db: cannot read or validate file");
  rmSync(database);
  execFileSync("python3", [
    "-c",
    "import sqlite3, sys; sqlite3.connect(sys.argv[1]).execute('CREATE TABLE sessions (id TEXT PRIMARY KEY)')",
    database,
  ]);
  reject("homelab/state.db: sessions.turn_started_at is missing");
  rmSync(database);
  mkdirSync(path.join(state, "profiles", "extra"));
  reject("profiles: only the homelab profile is allowed");
});

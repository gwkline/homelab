import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeAll, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const renderer = fileURLToPath(
  new URL("../dist/post-renderer-main.mjs", import.meta.url)
);
const hardener = fileURLToPath(
  new URL("../dist/harden-main.mjs", import.meta.url)
);

beforeAll(() => {
  execFileSync("npm", ["run", "build"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
});

const manifests = (text: string): unknown[] =>
  parseAllDocuments(text).map((document) => {
    expect(document.errors).toEqual([]);
    const value: unknown = document.toJS();
    return value;
  });

it("round-trips the pinned chart's webhooks through the Helm executable", () => {
  const input = readFileSync(
    new URL("../tests/policy-controller-0.10.8-webhooks.yaml", import.meta.url),
    "utf-8"
  );
  const rendered = spawnSync(renderer, { encoding: "utf-8", input });
  expect(rendered.error).toBeUndefined();
  expect(rendered.status).toBe(0);
  expect(rendered.stderr).toBe("");
  const hardened = manifests(rendered.stdout);
  expect(hardened).toHaveLength(2);
  expect(hardened).toEqual(
    manifests(
      input.replace(
        "    reinvocationPolicy: IfNeeded",
        [
          "    reinvocationPolicy: IfNeeded",
          "    matchConditions:",
          "      - name: exclude-status-updates",
          "        expression: \"!has(request.subResource) || request.subResource != 'status'\"",
        ].join("\n")
      )
    )
  );
  const again = spawnSync(renderer, {
    encoding: "utf-8",
    input: rendered.stdout,
  });
  expect(again.status).toBe(0);
  expect(again.stderr).toBe("");
  expect(manifests(again.stdout)).toEqual(hardened);
});

it.each([
  [
    "empty input",
    "",
    "Expected exactly one Sigstore workload mutating webhook",
  ],
  ["invalid YAML", "kind: [", "The rendered manifests are not valid YAML"],
])("the renderer rejects %s without writing a manifest", (_, input, error) => {
  const result = spawnSync(renderer, { encoding: "utf-8", input });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(error);
});

it.each([
  { args: [], name: "omitted" },
  { args: ["--kubeconfig"], name: "valueless" },
  { args: ["--kubeconfig="], name: "empty" },
  {
    args: ["--kubeconfig", "--server", "https://invalid.example"],
    name: "missing before another flag",
  },
])(
  "rejects an invalid explicit kubeconfig ($name) without kubectl",
  ({ args }) => {
    const result = spawnSync(process.execPath, [hardener, ...args], {
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/not-used", PATH: "" },
    });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--kubeconfig");
    expect(result.stderr).not.toContain("kubectl operation failed");
  }
);

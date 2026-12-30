import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { buildSync } from "esbuild";
import { expect, it } from "vitest";
import YAML from "yaml";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const artifact = fileURLToPath(
  new URL("../base/egress-canary.mjs", import.meta.url)
);
const script = "egress-canary.mjs";
const run = promisify(execFile);
const firewallSettleClock = `
  import assert from "node:assert/strict";

  const setTimeout = globalThis.setTimeout;
  let settleTimers = 0;
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay !== 5000) return setTimeout(callback, delay, ...args);
    settleTimers += 1;
    return setTimeout(callback, 0, ...args);
  };
  process.once("exit", () => {
    assert.equal(settleTimers, 1, "expected one 5000ms firewall-settle timer");
  });
`;
const fastSettle = [
  "--import",
  `data:text/javascript,${encodeURIComponent(firewallSettleClock)}`,
];
const runCanary = (targets: string, nodeArgs: readonly string[] = []) =>
  run(execPath, [...nodeArgs, artifact], {
    env: { TARGETS: targets },
    timeout: 10_000,
  });

interface Resource {
  readonly kind: string;
  readonly metadata: {
    readonly name: string;
    readonly namespace: string;
  };
  readonly data?: Readonly<Record<string, string>>;
  readonly spec?: object;
}

it("mounts the current canary bundle in the isolated work CronJob", () => {
  const rendered = execFileSync(
    "kubectl",
    ["kustomize", "deploy/policies/base"],
    {
      cwd: root,
      encoding: "utf-8",
    }
  );
  const resources = YAML.parseAllDocuments(rendered).map(
    (doc) => doc.toJS() as Resource
  );
  const jobs = resources.filter(
    (resource) =>
      resource.kind === "CronJob" && resource.metadata.name === "egress-canary"
  );
  expect(jobs.map((job) => job.metadata.namespace).toSorted()).toEqual([
    "work",
  ]);
  const {
    outputFiles: [bundle],
  } = buildSync({
    absWorkingDir: root,
    bundle: true,
    entryPoints: ["tools/egress-smoke/src/canary.ts"],
    format: "esm",
    minify: true,
    platform: "node",
    target: "node24",
    write: false,
  });
  const labels = { "app.kubernetes.io/name": "egress-canary" };
  for (const job of jobs) {
    const configMap = resources.find(
      (resource) =>
        resource.kind === "ConfigMap" &&
        resource.metadata.namespace === job.metadata.namespace &&
        resource.metadata.name.startsWith("egress-canary-script-")
    );
    expect(
      configMap?.data?.[script],
      "run npm --prefix tools/egress-smoke run build:canary"
    ).toBe(bundle?.text);
    // Client-side apply stores the ConfigMap in an annotation capped at 256 KiB.
    expect(Buffer.byteLength(JSON.stringify(configMap))).toBeLessThan(
      256 * 1024
    );
    expect(job).toMatchObject({
      metadata: { labels },
      spec: {
        jobTemplate: {
          metadata: { labels },
          spec: {
            template: {
              metadata: { labels },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    command: ["node", `/etc/egress-canary/${script}`],
                    env: [
                      {
                        name: "TARGETS",
                        value: "1.1.1.1:80 10.43.0.1:443 192.168.1.1:80",
                      },
                    ],
                    image: expect.stringMatching(
                      /^docker\.io\/library\/node@sha256:[\da-f]{64}$/u
                    ),
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [
                      {
                        mountPath: "/etc/egress-canary",
                        name: "script",
                        readOnly: true,
                      },
                    ],
                  },
                ],
                enableServiceLinks: false,
                securityContext: {
                  runAsGroup: 65_534,
                  runAsNonRoot: true,
                  runAsUser: 65_534,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumes: [
                  {
                    configMap: { name: configMap?.metadata.name },
                    name: "script",
                  },
                ],
              },
            },
          },
        },
        schedule: "*/30 * * * *",
      },
    });
  }
});

const listen = async () => {
  const server = createServer((socket) => socket.end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a TCP listener");
  }
  return { server, target: `127.0.0.1:${address.port}` };
};

const close = async (server: Server) => {
  const closed = once(server, "close");
  server.close();
  await closed;
};

it("schedules the default 5s settle delay and fails on reachable TCP but succeeds on refusal", async () => {
  const open = await listen();
  try {
    const refused = await listen();
    await close(refused.server);
    await Promise.all([
      expect(runCanary(open.target, fastSettle)).rejects.toMatchObject({
        code: 1,
        stderr: "",
        stdout: `egress-canary: reachable under default-deny: ${open.target}\n`,
      }),
      expect(runCanary(refused.target, fastSettle)).resolves.toMatchObject({
        stderr: "",
        stdout: `egress-canary: blocked ${refused.target}\n`,
      }),
    ]);
  } finally {
    await close(open.server);
  }
}, 20_000);

it.each([
  [" ", "TARGETS must not be empty"],
  ["127.0.0.1:65536", "invalid TCP target: 127.0.0.1:65536"],
])("fails on invalid TARGETS %j without probing", async (targets, message) => {
  await expect(runCanary(targets)).rejects.toMatchObject({
    code: 1,
    stderr: `egress-canary: ${message}\n`,
    stdout: "",
  });
});

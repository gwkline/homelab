import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vitest";
import { parse } from "yaml";

const run = promisify(execFile);
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf-8");
const section = (heading: string, next: string) =>
  readme.slice(readme.indexOf(heading), readme.indexOf(next));
const snippets = (text: string) =>
  [...text.matchAll(/^ *```sh\n(?<body>[\s\S]*?)^ *```/gmu)].map(
    ({ groups }) => groups?.["body"] ?? ""
  );

it.each([
  ["get crd", 1, false],
  ["wait --for=condition=ProxyClassReady", 1, false],
  ["", 0, true],
] as const)(
  "gates the HA dry run when the failed command prefix is %j",
  (failure, status, dryRun) => {
    const [prerequisites] = snippets(
      section("## Opt-in HA ingress\n", "### Roll back one route\n")
    );
    const result = spawnSync(
      "bash",
      [
        "-c",
        `k() { printf "%s\\n" "$*"; [[ "$*" != "$failure "* ]]; }
${prerequisites}`,
      ],
      { encoding: "utf-8", env: { ...process.env, failure } }
    );
    expect(result.status).toBe(status);
    expect(result.stdout.includes("apply --dry-run=server")).toBe(dryRun);
    expect(result.stdout).not.toContain("apply -f");
  }
);

const groupVersion = "networking.k8s.io/v1";
const groupPath = `/apis/${groupVersion}`;
const collection = `${groupPath}/namespaces/agents/ingresses`;
const version = { groupVersion, version: "v1" };
const apiGroup = {
  name: "networking.k8s.io",
  preferredVersion: version,
  versions: [version],
};
const discovery: Readonly<Record<string, object>> = {
  "/api": { apiVersion: "v1", kind: "APIVersions", versions: [] },
  "/apis": { apiVersion: "v1", groups: [apiGroup], kind: "APIGroupList" },
  [groupPath]: {
    apiVersion: "v1",
    groupVersion,
    kind: "APIResourceList",
    resources: [
      {
        kind: "Ingress",
        name: "ingresses",
        namespaced: true,
        singularName: "ingress",
        verbs: ["create", "delete", "get", "patch"],
      },
    ],
  },
};
const annotations = {
  ha: { "tailscale.com/proxy-group": "homelab-ingress" },
  standalone: { "tailscale.com/proxy-class": "homelab-core-standalone" },
};
const tags = { "tailscale.com/tags": "tag:k8s-operator" };
const ingress = (profile: keyof typeof annotations) => ({
  apiVersion: groupVersion,
  kind: "Ingress",
  metadata: {
    annotations: { ...tags, ...annotations[profile] },
    name: "executor",
    namespace: "agents",
    uid: "synthetic-executor",
  },
  spec: { ingressClassName: "tailscale" },
});

it.each([
  ["ha", "standalone"],
  ["standalone", "ha"],
] as const)(
  "retires %s before previewing and creating %s",
  async (from, to) => {
    const retirement = section(
      "### Retire the old Ingress before changing profiles\n",
      "### Preview and apply the target profile\n"
    );
    const rollback = section(
      "#### Roll back to standalone ingress\n",
      "## How exposure works\n"
    );
    const [remove] = snippets(from === "ha" ? rollback : retirement);
    const [preview, , apply] = snippets(
      section(
        "### Preview and apply the target profile\n",
        "### Verify standalone routes"
      )
    );
    expect(
      readme.slice(
        readme.indexOf("Save the route's prior desired Ingress"),
        readme.indexOf("### Retire the old Ingress before changing profiles\n")
      )
    ).not.toMatch(/\bk (?:apply|diff)\b/u);
    expect(remove).toBeDefined();
    expect(preview).toBeDefined();
    expect(apply).toBeDefined();
    if (from === "ha") {
      expect(remove).toMatch(/^KUBECONFIG=~\/kubeconfig-homelab kubectl /u);
    }
    const dir = mkdtempSync(path.join(tmpdir(), "tailscale-cutover-"));
    let current: unknown = ingress(from);
    const changes: { method: string; object: unknown }[] = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const notFound = {
        apiVersion: "v1",
        code: 404,
        kind: "Status",
        reason: "NotFound",
        status: "Failure",
      };
      if (req.method === "GET") {
        const body =
          url.pathname === `${collection}/executor`
            ? current
            : discovery[url.pathname];
        reply(body ? 200 : 404, body ?? notFound);
        return;
      }
      if (
        req.method === "DELETE" &&
        url.pathname === `${collection}/executor`
      ) {
        changes.push({ method: "delete", object: current });
        reply(200, current);
        current = undefined;
        return;
      }
      if (req.method === "POST" && url.pathname === collection && !current) {
        req.setEncoding("utf-8");
        let body = "";
        req.on("data", (chunk: string) => {
          body += chunk;
        });
        req.on("end", () => {
          const object: unknown = JSON.parse(body);
          const dryRun = url.searchParams.get("dryRun") === "All";
          changes.push({ method: dryRun ? "preview" : "create", object });
          if (!dryRun) {
            current = object;
          }
          reply(201, object);
        });
        return;
      }
      reply(404, notFound);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("missing fixture API address");
      }
      const config = path.join(dir, "kubeconfig-homelab");
      writeFileSync(
        config,
        JSON.stringify({
          apiVersion: "v1",
          clusters: [
            {
              cluster: { server: `http://127.0.0.1:${address.port}` },
              name: "fixture",
            },
          ],
          contexts: [{ context: { cluster: "fixture" }, name: "fixture" }],
          "current-context": "fixture",
          kind: "Config",
        })
      );
      const manifest = path.join(dir, "ingress.json");
      writeFileSync(manifest, JSON.stringify(ingress(to)));
      const execute = (script: string, kubeconfig = config) =>
        run("bash", ["-c", script], {
          env: { ...process.env, HOME: dir, KUBECONFIG: kubeconfig },
          timeout: 5000,
        });
      const vars = "ns=agents ingress=executor\n";
      // The fixture implements resource discovery but not the OpenAPI schema.
      const kubectl =
        'kubectl() { command kubectl "$@" --cache-dir "$HOME/cache"; }\n';
      const k =
        'k() { if [[ "$1" == apply ]]; then kubectl "$@" --validate=false; else kubectl "$@"; fi; }\n';
      await execute(
        `${kubectl}${from === "ha" ? "" : k}${vars}${remove}`,
        from === "ha" ? path.join(dir, "unused-kubeconfig") : config
      );
      const applyScript = (block: string | undefined) =>
        `${kubectl}${k}route_file="${manifest}"\n${block}`;
      const previewed = await execute(applyScript(preview));
      await execute(applyScript(apply));
      const target = {
        ...tags,
        ...annotations[to],
        "kubectl.kubernetes.io/last-applied-configuration": expect.any(String),
      };
      expect(parse(previewed.stdout).metadata.annotations).toEqual(target);
      expect(changes).toEqual([
        { method: "delete", object: ingress(from) },
        ...["preview", "preview", "create"].map((method) => ({
          method,
          object: expect.objectContaining({
            metadata: expect.objectContaining({ annotations: target }),
          }),
        })),
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

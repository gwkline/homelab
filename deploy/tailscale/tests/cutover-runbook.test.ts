import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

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
const policyCollection = `${groupPath}/namespaces/agents/networkpolicies`;
const policyPath = `${policyCollection}/allow-tailscale-to-console`;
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
      {
        kind: "NetworkPolicy",
        name: "networkpolicies",
        namespaced: true,
        singularName: "networkpolicy",
        verbs: ["get", "patch"],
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

interface Manifest {
  readonly metadata: { readonly annotations?: Record<string, string> };
  readonly spec: Record<string, unknown>;
}

const renderConsole = async (profile: keyof typeof annotations) => {
  const { stdout } = await run(process.execPath, [
    fileURLToPath(
      new URL("../../../scripts/ci/render-manifests.ts", import.meta.url)
    ),
    "--profile",
    profile,
    "console",
  ]);
  const [policy, route] = parseAllDocuments(stdout);
  if (!policy || !route) {
    throw new Error("missing Console policy or Ingress");
  }
  return {
    policy: policy.toJSON() as Manifest,
    route: route.toJSON() as Manifest,
    yaml: stdout,
  };
};

const removeIngress = (from: keyof typeof annotations) => {
  const retirement = section(
    "### Retire the old Ingress before changing profiles\n",
    "### Preview and apply the target profile\n"
  );
  const rollback = section(
    "#### Roll back to standalone ingress\n",
    "## How exposure works\n"
  );
  const [remove] = snippets(from === "ha" ? rollback : retirement);
  expect(remove).toBeDefined();
  if (from === "ha") {
    expect(remove).toMatch(/^KUBECONFIG=~\/kubeconfig-homelab kubectl /mu);
  }
  return remove;
};

it.each(["ha", "standalone"] as const)(
  "refuses to delete the %s Ingress without a nonempty saved manifest",
  async (from) => {
    const dir = mkdtempSync(path.join(tmpdir(), "tailscale-saved-route-"));
    try {
      const empty = path.join(dir, "empty.yaml");
      writeFileSync(empty, "");
      const script = `kubectl() { echo "unexpected kubectl invocation"; return 42; }
k() { kubectl "$@"; }
ns=agents ingress=console
${removeIngress(from)}`;
      for (const saved of [undefined, path.join(dir, "missing.yaml"), empty]) {
        await expect(
          run("bash", ["-c", script], {
            env: { ...process.env, saved_route_file: saved },
            timeout: 5000,
          })
        ).rejects.toMatchObject({ code: 1, stdout: "" });
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

it.each([
  ["ha", "standalone", false],
  ["standalone", "ha", false],
  ["ha", "standalone", true],
  ["standalone", "ha", true],
] as const)(
  "switches %s to %s (reject Ingress creation: %s)",
  async (from, to, rejectCreate) => {
    const remove = removeIngress(from);
    const [preview, , apply] = snippets(
      section(
        "### Preview and apply the target profile\n",
        "### Verify standalone routes"
      )
    );
    expect(
      readme.slice(
        readme.indexOf("Before deleting any Ingress, save the route"),
        readme.indexOf("### Retire the old Ingress before changing profiles\n")
      )
    ).not.toMatch(/\bk (?:apply|diff)\b/u);
    expect(preview).toBeDefined();
    expect(apply).toBeDefined();
    const [prior, next] = rejectCreate
      ? await Promise.all([renderConsole(from), renderConsole(to)])
      : [undefined, undefined];
    const initial = prior
      ? {
          ...prior.route,
          metadata: { ...prior.route.metadata, uid: "synthetic-console" },
        }
      : ingress(from);
    const name = prior ? "console" : "executor";
    const dir = mkdtempSync(path.join(tmpdir(), "tailscale-cutover-"));
    let current: unknown = initial;
    let policy = prior?.policy;
    let rejectNextCreate = rejectCreate;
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
        let body = discovery[url.pathname];
        if (url.pathname === `${collection}/${name}`) {
          body = current;
        } else if (url.pathname === policyPath) {
          body = policy;
        }
        reply(body ? 200 : 404, body ?? notFound);
        return;
      }
      if (req.method === "DELETE" && url.pathname === `${collection}/${name}`) {
        changes.push({ method: "delete", object: current });
        reply(200, current);
        current = undefined;
        return;
      }
      const create =
        req.method === "POST" && url.pathname === collection && !current;
      if (
        create ||
        (req.method === "PATCH" && url.pathname === policyPath && policy)
      ) {
        req.setEncoding("utf-8");
        let body = "";
        req.on("data", (chunk: string) => {
          body += chunk;
        });
        req.on("end", () => {
          const object = JSON.parse(body) as Manifest;
          const dryRun = url.searchParams.get("dryRun") === "All";
          if (!create && policy) {
            const patched = {
              ...policy,
              metadata: { ...policy.metadata, ...object.metadata },
              spec: { ...policy.spec, ...object.spec },
            };
            changes.push({
              method: dryRun ? "preview policy" : "patch policy",
              object: patched,
            });
            if (!dryRun) {
              policy = patched;
            }
            reply(200, patched);
            return;
          }
          if (rejectNextCreate && !dryRun) {
            rejectNextCreate = false;
            changes.push({ method: "reject create", object });
            reply(422, {
              ...notFound,
              code: 422,
              message: "fixture rejected Ingress creation",
              reason: "Invalid",
            });
            return;
          }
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
      const manifest = path.join(dir, "target.yaml");
      writeFileSync(manifest, next?.yaml ?? JSON.stringify(ingress(to)));
      const execute = (
        script: string,
        kubeconfig = config,
        savedRouteFile?: string
      ) =>
        run("bash", ["-c", script], {
          env: {
            ...process.env,
            HOME: dir,
            KUBECONFIG: kubeconfig,
            saved_route_file: savedRouteFile,
          },
          timeout: 5000,
        });
      const vars = `ns=agents ingress=${name}\n`;
      // The fixture implements resource discovery but not the OpenAPI schema.
      const kubectl =
        'kubectl() { if [[ " $* " == *" apply "* ]]; then command kubectl "$@" --validate=false --cache-dir "$HOME/cache"; else command kubectl "$@" --cache-dir "$HOME/cache"; fi; }\n';
      const k = 'k() { kubectl "$@"; }\n';
      const deleteKubeconfig =
        from === "ha" ? path.join(dir, "unused-kubeconfig") : config;
      const removeScript = `${from === "ha" ? "" : k}${vars}${remove}`;
      const saved = path.join(dir, "prior.yaml");
      writeFileSync(saved, prior?.yaml ?? JSON.stringify(ingress(from)));
      await execute(`${kubectl}${removeScript}`, deleteKubeconfig, saved);
      const applyScript = (block: string | undefined) =>
        `${kubectl}${k}route_file="${manifest}"\n${block}`;
      if (prior && next) {
        await expect(execute(applyScript(apply))).rejects.toThrow(
          "fixture rejected Ingress creation"
        );
        expect(changes.map(({ method }) => method)).toEqual([
          "delete",
          "preview policy",
          "preview",
          "patch policy",
          "reject create",
        ]);
        expect(changes[0]?.object).toEqual(initial);
        expect(current).toBeUndefined();
        expect(policy?.spec).toEqual(next.policy.spec);
        expect(policy?.spec).not.toEqual(prior.policy.spec);

        const [restorePreview, restoreDiff, restore] = snippets(
          section(
            "#### Recover an interrupted profile switch\n",
            "#### Roll back to standalone ingress\n"
          )
        );
        expect(restorePreview).toBeDefined();
        expect(restoreDiff).toMatch(/kubectl .*diff -f "\$saved_route_file"/u);
        expect(restore).toBeDefined();
        const recover = (block: string | undefined) =>
          execute(
            `${kubectl}${block}`,
            path.join(dir, "unused-kubeconfig"),
            saved
          );
        await recover(restorePreview);
        expect(current).toBeUndefined();
        expect(policy?.spec).toEqual(next.policy.spec);
        await recover(restore);
        expect(changes.slice(5).map(({ method }) => method)).toEqual([
          "preview policy",
          "preview",
          "patch policy",
          "create",
        ]);
        expect(current).toMatchObject(prior.route);
        expect(current).not.toMatchObject(next.route);
        expect(policy?.spec).toEqual(prior.policy.spec);
        return;
      }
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

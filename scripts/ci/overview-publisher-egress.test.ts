import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { beforeAll, expect, it } from "vitest";
import YAML from "yaml";

import { overviewEvidenceManifests } from "../../deploy/console/overview-evidence-manifests.ts";
import { stage } from "../../deploy/console/stage-overview-evidence.ts";
import { dnsEgress, publicInternet } from "./manifest-schema.ts";

interface Selector {
  readonly matchExpressions?: readonly {
    readonly key: string;
    readonly operator: string;
    readonly values?: readonly string[];
  }[];
  readonly matchLabels?: Readonly<Record<string, string>>;
}
interface Resource {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec?: {
    readonly egress?: readonly {
      readonly ports?: readonly { readonly port: number }[];
      readonly to: readonly { readonly ipBlock?: { readonly cidr: string } }[];
    }[];
    readonly jobTemplate?: {
      readonly spec: {
        readonly template: {
          readonly metadata: {
            readonly labels: Readonly<Record<string, string>>;
          };
          readonly spec: {
            readonly containers: readonly { readonly image: string }[];
          };
        };
      };
    };
    readonly podSelector?: Selector;
    readonly policyTypes?: readonly string[];
  };
  readonly rules?: readonly { readonly resources?: readonly string[] }[];
  readonly subjects?: readonly {
    readonly name: string;
    readonly namespace?: string;
  }[];
}

const publisher = "console-overview-evidence";
const fleet = "console-fleet-snapshot-publisher";
const node = YAML.parse(
  readFileSync("clusters/home/node/node.yaml", "utf-8")
) as { readonly data: Readonly<Record<string, string>> };
const agentIp = node.data.ip ?? "";
const image =
  "ghcr.io/gwkline/homelab/console@sha256:02cde497e74fd362b4ad369df5f9a6b3ebbc4fa33298ea9f9209ab76e1cde50d";
let render: string;
let home: readonly Resource[];
const parse = (yaml: string) =>
  YAML.parseAllDocuments(yaml).map((doc) => doc.toJS() as Resource);
const find = (docs: readonly Resource[], kind: string, name: string) =>
  docs.find((doc) => doc.kind === kind && doc.metadata.name === name);
const matches = (
  selector: Selector,
  labels: Readonly<Record<string, string>>
) =>
  Object.entries(selector.matchLabels ?? {}).every(
    ([key, value]) => labels[key] === value
  ) &&
  (selector.matchExpressions ?? []).every(({ key, operator, values = [] }) => {
    const value = labels[key];
    if (operator === "Exists") {
      return value !== undefined;
    }
    if (operator === "DoesNotExist") {
      return value === undefined;
    }
    const included = value !== undefined && values.includes(value);
    return operator === "In" ? included : operator === "NotIn" && !included;
  });
const selectEgress = (labels: Readonly<Record<string, string>>) =>
  home.filter(
    (doc) =>
      doc.kind === "NetworkPolicy" &&
      doc.metadata.namespace === "agents" &&
      doc.spec?.policyTypes?.includes("Egress") &&
      matches(doc.spec.podSelector ?? {}, labels)
  );

beforeAll(() => {
  render = execFileSync("kubectl", ["kustomize", "clusters/home"], {
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: "/dev/null" },
    maxBuffer: 16 * 1024 * 1024,
  });
  home = parse(render);
});

it("selects only dedicated Overview egress and preserves unrelated baseline grants", () => {
  const labels = find(home, "CronJob", publisher)?.spec?.jobTemplate?.spec
    .template.metadata.labels;
  expect(labels?.app).toBe(publisher);
  const selected = selectEgress(labels ?? {});
  expect(selected.map(({ metadata }) => metadata.name)).toStrictEqual([
    publisher,
  ]);
  const rules = selected.flatMap((doc) => doc.spec?.egress ?? []);
  const api = ["ip", "server-2", "server-3", "api-vip"].map(
    (key) => `${node.data[key]}/32`
  );
  expect(api.every((cidr) => cidr.startsWith("192.168."))).toBe(true);
  expect(
    rules.map(({ to }) => to.flatMap((peer) => peer.ipBlock?.cidr ?? []))
  ).toStrictEqual([["10.43.0.1/32", ...api], [], [], [`${agentIp}/32`]]);
  expect(
    rules.map(({ ports }) => ports?.map(({ port }) => port))
  ).toStrictEqual([[443, 6443], [53, 53], [8428], [10_250]]);
  const baseline = find(home, "NetworkPolicy", "agents-egress-default");
  expect(baseline?.spec?.egress).toStrictEqual([
    dnsEgress,
    {
      to: ["10.42.0.0/16", "10.43.0.0/16"].map((cidr) => ({
        ipBlock: { cidr },
      })),
    },
    { to: [publicInternet] },
  ]);
  for (const app of [
    publisher,
    `${publisher}-publisher`,
    fleet,
    "console-actions",
  ]) {
    expect(matches(baseline?.spec?.podSelector ?? {}, { app })).toBe(false);
  }
  expect(matches(baseline?.spec?.podSelector ?? {}, { app: "console" })).toBe(
    true
  );
  expect(
    matches(baseline?.spec?.podSelector ?? {}, {
      "homelab.gwkline.io/ssd-headroom-managed": "true",
    })
  ).toBe(false);
  expect(
    find(home, "NetworkPolicy", "victoriametrics-from-overview-evidence")
  ).toBeDefined();
});

it("does not grant Secret access to the publisher", () => {
  const roles = home.filter(
    (doc) =>
      ["Role", "ClusterRole"].includes(doc.kind) &&
      doc.metadata.name === publisher
  );
  expect(roles).toHaveLength(4);
  const bindings = home.filter((doc) =>
    doc.subjects?.some(
      (subject) => subject.name === publisher && subject.namespace === "agents"
    )
  );
  expect(bindings.map(({ metadata }) => metadata.name)).toStrictEqual(
    roles.map(({ metadata }) => metadata.name)
  );
  const optionalRoles = ["nas-backup", "photos"].flatMap((base) =>
    parse(
      readFileSync(`deploy/${base}/base/overview-evidence-rbac.yaml`, "utf-8")
    ).filter((doc) => doc.kind === "Role")
  );
  expect(
    [...roles, ...optionalRoles].flatMap(
      (doc) => doc.rules?.flatMap((rule) => rule.resources ?? []) ?? []
    )
  ).not.toEqual(
    expect.arrayContaining([expect.stringMatching(/^(?:secrets|\*)$/u)])
  );
});

it("stages only the scoped home objects with the digest and agent-1 /32", () => {
  const output = stage(render, image, agentIp);
  const docs = parse(output);
  const key = ({ kind, metadata }: Pick<Resource, "kind" | "metadata">) =>
    [kind, metadata.namespace, metadata.name].join("/");
  expect(docs.map(key).toSorted()).toStrictEqual(
    [
      ...overviewEvidenceManifests.map(key),
      "NetworkPolicy/agents/agents-egress-default",
    ].toSorted()
  );
  expect(
    find(
      docs,
      "CronJob",
      publisher
    )?.spec?.jobTemplate?.spec.template.spec.containers.map(
      (container) => container.image
    )
  ).toStrictEqual([image]);
  expect(
    find(docs, "NetworkPolicy", publisher)?.spec?.egress?.at(-1)?.to
  ).toStrictEqual([{ ipBlock: { cidr: `${agentIp}/32` } }]);
  expect(output).not.toMatch(/127\.|:latest/u);
});

it("rejects empty inputs, tags, placeholder digests and incorrect host addresses", () => {
  const homeRender = render;
  for (const [ref, ip] of [
    ["", agentIp],
    [`${image.split("@")[0]}:latest`, agentIp],
    [image.replace(/:[a-f0-9]{64}$/u, `:${"0".repeat(64)}`), agentIp],
    [image, ""],
    [image, "127.0.0.1"],
    [image, "192.0.2.1"],
    [image, "192.168.0.0/16"],
    // A LAN address other than the one git resolves for server 1.
    [image, agentIp.replace(/\d+$/u, (octet) => String(255 - Number(octet)))],
  ]) {
    expect(() => stage(homeRender, ref ?? "", ip ?? "")).toThrow();
  }
});

it("rejects absent, unresolved or widened home policies", () => {
  const widened = YAML.parseAllDocuments(render);
  widened
    .find(
      (doc) =>
        doc.get("kind") === "NetworkPolicy" &&
        doc.getIn(["metadata", "name"]) === publisher
    )
    ?.setIn(
      ["spec", "egress", 3, "to", 0, "ipBlock", "cidr"],
      "192.168.0.0/16"
    );
  for (const invalid of [
    "",
    widened.map((doc) => doc.toString()).join("---\n"),
    readFileSync("deploy/console/base/overview-evidence.yaml", "utf-8"),
    execFileSync("kubectl", ["kustomize", "deploy/console/base"], {
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/dev/null" },
      maxBuffer: 16 * 1024 * 1024,
    }),
  ]) {
    expect(() => stage(invalid, image, agentIp)).toThrow();
  }
});

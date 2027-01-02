import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { isDeepStrictEqual } from "node:util";

import YAML from "yaml";

import { overviewEvidenceManifests } from "./overview-evidence-manifests.ts";

interface Identity {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
}

const name = "console-overview-evidence";
const baseline = {
  kind: "NetworkPolicy",
  metadata: { name: "agents-egress-default", namespace: "agents" },
};
const identity = ({ kind, metadata }: Identity) => [
  kind,
  metadata.namespace,
  metadata.name,
];
const consoleImage =
  /^ghcr\.io\/gwkline\/homelab\/console@sha256:(?<digest>[a-f0-9]{64})$/u;
const apiPeer = (index: number) => [
  "spec",
  "egress",
  0,
  "to",
  index,
  "ipBlock",
  "cidr",
];
const kubeletPeer = ["spec", "egress", 3, "to", 0, "ipBlock", "cidr"];
const template = overviewEvidenceManifests.find(
  (object) => object.kind === "NetworkPolicy" && object.metadata.name === name
);
const lanIp = (ip: string) => isIPv4(ip) && ip.startsWith("192.168.");
const validApiHost = (cidr: unknown) =>
  typeof cidr === "string" && cidr.endsWith("/32") && lanIp(cidr.slice(0, -3));

const select = (
  docs: ReturnType<typeof YAML.parseAllDocuments>,
  object: Identity
) => {
  const [kind, namespace, objectName] = identity(object);
  const found = docs.filter(
    (doc) =>
      doc.get("kind") === kind &&
      doc.getIn(["metadata", "namespace"]) === namespace &&
      doc.getIn(["metadata", "name"]) === objectName
  );
  const [doc] = found;
  if (found.length !== 1 || !doc) {
    throw new Error(
      `Expected exactly one ${kind}/${namespace ?? "cluster"}/${objectName}`
    );
  }
  return doc;
};

export const stage = (render: string, image: string, agentIp: string) => {
  const digest = consoleImage.exec(image)?.groups?.digest;
  if (!digest || /^(?<pattern>[a-f0-9]+)\k<pattern>+$/u.test(digest)) {
    throw new Error(
      "Supply the signed Console image as ghcr.io/gwkline/homelab/console@sha256:<digest>, not a tag or placeholder"
    );
  }
  if (!lanIp(agentIp)) {
    throw new Error(
      "AGENT_1_IP must be the reserved agent-1 LAN IPv4 InternalIP (without a prefix)"
    );
  }
  const docs = YAML.parseAllDocuments(render);
  if (docs.some((doc) => doc.errors.length > 0)) {
    throw new Error("Invalid home YAML render");
  }
  const policy = select(docs, {
    kind: "NetworkPolicy",
    metadata: { name, namespace: "agents" },
  });
  if (
    policy.getIn(apiPeer(0)) !== "10.43.0.1/32" ||
    ![1, 2, 3, 4].every((index) => validApiHost(policy.getIn(apiPeer(index))))
  ) {
    throw new Error(
      "Stage from the home render with resolved /32 API destinations"
    );
  }
  // The live address is an independent check on the one git resolves, so a
  // stale clusters/home/node cannot stage a peer the publisher never reaches.
  if (policy.getIn(kubeletPeer) !== `${agentIp}/32`) {
    throw new Error(
      "AGENT_1_IP is not the /32 kubelet destination in the home render (see data.ip in clusters/home/node/node.yaml)"
    );
  }
  const normalized = policy.clone();
  normalized.setIn(kubeletPeer, "127.0.0.6/32");
  for (const [index, host] of [
    "127.0.0.2",
    "127.0.0.3",
    "127.0.0.4",
    "127.0.0.5",
  ].entries()) {
    normalized.setIn(apiPeer(index + 1), `${host}/32`);
  }
  const egress = normalized.getIn(["spec", "egress"], true);
  if (
    !template ||
    template.kind !== "NetworkPolicy" ||
    !("egress" in template.spec) ||
    !YAML.isSeq(egress) ||
    !isDeepStrictEqual(egress.toJSON(), template.spec.egress)
  ) {
    throw new Error("Overview publisher egress differs from the scoped policy");
  }

  const job = select(docs, {
    kind: "CronJob",
    metadata: { name, namespace: "agents" },
  });
  job.setIn(
    [
      "spec",
      "jobTemplate",
      "spec",
      "template",
      "spec",
      "containers",
      0,
      "image",
    ],
    image
  );
  const publisher = overviewEvidenceManifests.filter(
    (object) => object.kind !== "CronJob"
  );
  return [
    ...publisher.map((object) => select(docs, object)),
    select(docs, baseline),
    job,
  ]
    .map((doc) => YAML.stringify(doc.toJS()))
    .join("---\n");
};

if (import.meta.main) {
  try {
    process.stdout.write(
      stage(
        readFileSync(0, "utf-8"),
        process.argv[2] ?? "",
        process.env.AGENT_1_IP ?? ""
      )
    );
  } catch (error) {
    process.stderr.write(
      `stage-overview-evidence: ${error instanceof Error ? error.message : "staging failed"}\n`
    );
    process.exitCode = 1;
  }
}

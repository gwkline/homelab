import { isDeepStrictEqual } from "node:util";

import { Predicate } from "effect";
import YAML from "yaml";

export interface K8sObject {
  readonly data?: Record<string, unknown>;
  readonly kind?: string;
  readonly metadata?: {
    readonly annotations?: Record<string, unknown>;
    readonly labels?: Record<string, unknown>;
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly spec?: Record<string, unknown>;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? (value as Record<string, unknown>) : {};

const asArray = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const compareAscii = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

const namespaceOf = (doc: K8sObject): string =>
  doc.metadata?.namespace ?? "default";

const refOf = (doc: K8sObject): string =>
  `${doc.kind ?? "Unknown"}/${doc.metadata?.name ?? "<unnamed>"} (${namespaceOf(doc)})`;

const podTemplateOf = (doc: K8sObject): Record<string, unknown> | undefined => {
  const { kind } = doc;
  if (kind === "CronJob") {
    const jobTemplate = asRecord(doc.spec?.jobTemplate);
    const jobSpec = asRecord(jobTemplate.spec);
    return Predicate.isObject(jobSpec.template)
      ? (jobSpec.template as Record<string, unknown>)
      : undefined;
  }
  if (kind === "Pod") {
    return doc as unknown as Record<string, unknown>;
  }
  if (
    kind === "Deployment" ||
    kind === "StatefulSet" ||
    kind === "DaemonSet" ||
    kind === "ReplicaSet" ||
    kind === "Job"
  ) {
    return Predicate.isObject(doc.spec?.template)
      ? (doc.spec.template as Record<string, unknown>)
      : undefined;
  }
  return undefined;
};

export const parseRenderedYaml = (content: string): K8sObject[] => {
  const docs: K8sObject[] = [];
  for (const doc of YAML.parseAllDocuments(content)) {
    if (doc.errors.length > 0) {
      throw new Error(doc.errors.map((err) => err.message).join("; "));
    }
    const value: unknown = doc.toJSON();
    if (Predicate.isObject(value)) {
      docs.push(value as K8sObject);
    }
  }
  return docs;
};

export const parseGitOwner = (remoteUrl: string): string => {
  const match = /[:/](?<owner>[^/]+)\/[^/]+(?:\.git)?$/u.exec(remoteUrl.trim());
  return match?.groups?.owner ?? "";
};

export const checkKustomizeLayout = (
  files: readonly string[],
  readContent: (file: string) => string
): readonly string[] => {
  const problems: string[] = [];
  for (const file of files) {
    if (/^deploy\/components\/[^/]+\/kustomization\.yaml$/u.test(file)) {
      continue;
    }
    if (/^deploy\/[^/]+\/base\/kustomization\.yaml$/u.test(file)) {
      const lines = readContent(file).split(/\r?\n/u);
      if (!lines.includes("  - ../../components/labels")) {
        problems.push(`${file} does not include deploy/components/labels`);
      }
      continue;
    }
    if (
      file === "deploy/hermes/trial/desktop/kustomization.yaml" ||
      file === "deploy/hermes/trial/desktop-activated/kustomization.yaml" ||
      file === "deploy/hermes/trial/desktop-backup-b2/kustomization.yaml" ||
      file ===
        "deploy/hermes/trial/desktop-standalone-ingress/kustomization.yaml" ||
      file === "deploy/hermes/trial/protected-api/kustomization.yaml" ||
      file === "deploy/victoriametrics/notify/kustomization.yaml" ||
      /^deploy\/console\/trial(?:\/(?:egress-opt-in|photos))?\/kustomization\.yaml$/u.test(
        file
      )
    ) {
      continue;
    }
    problems.push(
      `kustomization outside deploy/<component>/base or an approved trial: ${file}`
    );
  }
  return problems;
};

export const expandCronField = (
  field: string,
  lo: number,
  hi: number
): string | null => {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    let range = part;
    let step = 1;
    const slashIndex = part.indexOf("/");
    if (slashIndex !== -1) {
      range = part.slice(0, slashIndex);
      const rawStep = part.slice(slashIndex + 1);
      if (!/^\d+$/u.test(rawStep)) {
        return null;
      }
      step = Math.trunc(Number(rawStep));
      if (step === 0) {
        return null;
      }
    }

    let start: number;
    let end: number;
    if (range === "*") {
      start = lo;
      end = hi;
    } else {
      const dashMatch = /^(?<start>\d+)-(?<end>\d+)$/u.exec(range);
      if (dashMatch?.groups?.start && dashMatch.groups.end) {
        start = Math.trunc(Number(dashMatch.groups.start));
        end = Math.trunc(Number(dashMatch.groups.end));
      } else if (/^\d+$/u.test(range)) {
        start = Math.trunc(Number(range));
        end = slashIndex === -1 ? start : hi;
      } else {
        return null;
      }
    }

    if (start < lo || end > hi || start > end) {
      return null;
    }
    for (let n = start; n <= end; n += step) {
      values.add(n);
    }
  }
  if (values.size === 0) {
    return null;
  }
  return [...values].toSorted((a, b) => a - b).join(" ");
};

export const cronScheduleKey = (schedule: string): string => {
  const parts = schedule.trim().split(/\s+/u);
  if (parts.length === 5) {
    const [m, h, dom, mon, dow] = parts;
    if (m && h) {
      const mset = expandCronField(m, 0, 59);
      const hset = expandCronField(h, 0, 23);
      if (mset !== null && hset !== null) {
        return `M[${mset} ]H[${hset} ]${dom}|${mon}|${dow}`;
      }
    }
  }
  return `RAW:${schedule}`;
};

export interface CronScheduleCollision {
  readonly first: string;
  readonly key: string;
  readonly second: string;
}

export const findCronJobScheduleCollisions = (
  yamlFiles: readonly { readonly content: string; readonly file: string }[]
): readonly CronScheduleCollision[] => {
  const owners = new Map<string, string>();
  const collisions: CronScheduleCollision[] = [];

  for (const { content, file } of yamlFiles) {
    for (const doc of parseRenderedYaml(content)) {
      if (doc.kind !== "CronJob") {
        continue;
      }
      const schedule = asString(doc.spec?.schedule)?.trim();
      if (!schedule) {
        continue;
      }
      const name = doc.metadata?.name ?? "<unnamed>";
      const owner = `${file}: ${name} (schedule: "${schedule}")`;
      const key = cronScheduleKey(schedule);
      const existing = owners.get(key);
      if (existing === undefined) {
        owners.set(key, owner);
      } else {
        collisions.push({ first: existing, key, second: owner });
      }
    }
  }

  return collisions;
};

const TAILNET_PATTERN = /[a-z0-9][a-z0-9-]*\.ts\.net/u;
const TAILNET_ALLOW_PATTERN = /e\.g\.|for example|never hard-coded/iu;

export const findHardCodedTailnetLines = (
  file: string,
  content: string
): readonly string[] => {
  const hits: string[] = [];
  const lines = content.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (
      TAILNET_PATTERN.test(line) &&
      !line.includes("<tailnet>") &&
      !TAILNET_ALLOW_PATTERN.test(line)
    ) {
      hits.push(`${file}:${i + 1}:${line}`);
    }
  }
  return hits;
};

export const isAllowedEgressCidr = (cidr: string): boolean => {
  if (cidr === "0.0.0.0/0") {
    return true;
  }
  const match = /^(?<a1>\d+)\.(?<a2>\d+)\.\d+\.\d+\/\d+$/u.exec(cidr);
  if (!match?.groups?.a1 || !match.groups.a2) {
    return false;
  }
  const o1 = Math.trunc(Number(match.groups.a1));
  const o2 = Math.trunc(Number(match.groups.a2));
  return (
    o1 === 10 ||
    o1 === 127 ||
    (o1 === 172 && o2 >= 16 && o2 <= 31) ||
    (o1 === 192 && o2 === 168) ||
    (o1 === 169 && o2 === 254) ||
    (o1 === 100 && o2 >= 64 && o2 <= 127)
  );
};

const collectIpBlockCidrs = (value: unknown, out: string[]): void => {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectIpBlockCidrs(item, out);
    }
    return;
  }
  if (!Predicate.isObject(value)) {
    return;
  }
  const record = value as Record<string, unknown>;
  const ipBlock = asRecord(record.ipBlock);
  const cidr = asString(ipBlock.cidr);
  if (cidr !== undefined) {
    out.push(cidr);
  }
  for (const child of Object.values(record)) {
    collectIpBlockCidrs(child, out);
  }
};

export const findVendorIpCidrs = (
  file: string,
  content: string
): readonly string[] => {
  const cidrs: string[] = [];
  for (const doc of YAML.parseAllDocuments(content)) {
    if (doc.errors.length === 0) {
      collectIpBlockCidrs(doc.toJS(), cidrs);
    }
  }
  return cidrs
    .filter((cidr) => !isAllowedEgressCidr(cidr))
    .map((cidr) => `  ${file}: ipBlock.cidr=${cidr}`);
};

export const findForeignHomelabImages = (
  file: string,
  content: string,
  owner: string
): readonly string[] => {
  const expected = `ghcr.io/${owner}/homelab/`;
  const hits: string[] = [];
  const lines = content.split(/\r?\n/u);
  for (const line of lines) {
    if (
      /image: ghcr\.io\/[^/]+\/homelab\//u.test(line) &&
      !line.includes(expected)
    ) {
      hits.push(`foreign image ref in ${file}: ${line}`);
    }
  }
  return hits;
};

const uniqueSorted = (items: readonly string[]): readonly string[] =>
  [...new Set(items)].toSorted(compareAscii);

export const checkServiceAccounts = (
  docs: readonly K8sObject[]
): readonly string[] => {
  const accounts = new Set<string>();
  for (const doc of docs) {
    if (doc.kind === "ServiceAccount" && doc.metadata?.name) {
      accounts.add(`${namespaceOf(doc)}/${doc.metadata.name}`);
    }
  }
  const problems: string[] = [];
  for (const doc of docs) {
    const template = podTemplateOf(doc);
    const sa = asString(asRecord(template?.spec).serviceAccountName);
    if (sa && !accounts.has(`${namespaceOf(doc)}/${sa}`)) {
      problems.push(
        `${refOf(doc)}: ServiceAccount ${sa} is not in any rendered manifest`
      );
    }
  }
  return uniqueSorted(problems);
};

export const checkFactoryProfiles = (
  docs: readonly K8sObject[]
): readonly string[] => {
  const selected = new Set<string>();
  for (const doc of docs) {
    if (doc.kind !== "NetworkPolicy") {
      continue;
    }
    const ns = namespaceOf(doc);
    const selector = asRecord(doc.spec?.podSelector);
    const matchLabels = asRecord(selector.matchLabels);
    const labelVal = asString(matchLabels["factory.gwkline.io/profile"]);
    if (labelVal) {
      selected.add(`${ns}/${labelVal}`);
    }
    for (const expr of asArray(selector.matchExpressions)) {
      const rec = asRecord(expr);
      if (rec.key === "factory.gwkline.io/profile" && rec.operator === "In") {
        for (const val of asArray(rec.values)) {
          if (typeof val === "string") {
            selected.add(`${ns}/${val}`);
          }
        }
      }
    }
  }

  const problems: string[] = [];
  for (const doc of docs) {
    const template = podTemplateOf(doc);
    const labels = asRecord(asRecord(template?.metadata).labels);
    const profile = asString(labels["factory.gwkline.io/profile"]);
    if (profile && !selected.has(`${namespaceOf(doc)}/${profile}`)) {
      problems.push(
        `${refOf(doc)}: no NetworkPolicy selects factory.gwkline.io/profile=${profile}`
      );
    }
  }
  return uniqueSorted(problems);
};

const matchExpression = (
  expr: Record<string, unknown>,
  labels: Record<string, unknown>
): boolean => {
  const key = asString(expr.key);
  if (!key) {
    return false;
  }
  const value = labels[key] ?? null;
  const values = asArray(expr.values);
  switch (expr.operator) {
    case "In": {
      return value !== null && values.includes(value);
    }
    case "NotIn": {
      return value === null || !values.includes(value);
    }
    case "Exists": {
      return value !== null;
    }
    case "DoesNotExist": {
      return value === null;
    }
    default: {
      return false;
    }
  }
};

const selectorMatches = (
  selector: Record<string, unknown>,
  labels: Record<string, unknown>
): boolean => {
  const expressions: Record<string, unknown>[] = [];
  for (const [key, value] of Object.entries(asRecord(selector.matchLabels))) {
    expressions.push({ key, operator: "In", values: [value] });
  }
  for (const expr of asArray(selector.matchExpressions)) {
    expressions.push(asRecord(expr));
  }
  return expressions.every((expr) => matchExpression(expr, labels));
};

const isFactoryPolicy = (doc: K8sObject): boolean => {
  const selector = asRecord(doc.spec?.podSelector);
  const labelKeys = Object.keys(asRecord(selector.matchLabels));
  const exprKeys = asArray(selector.matchExpressions)
    .map((expr) => asString(asRecord(expr).key))
    .filter((key): key is string => key !== undefined);
  return [...labelKeys, ...exprKeys].some((key) =>
    key.startsWith("factory.gwkline.io/")
  );
};

export const checkSandboxEgressOverlap = (
  docs: readonly K8sObject[]
): readonly string[] => {
  const sandboxEgressPolicies = docs.filter(
    (doc) =>
      doc.kind === "NetworkPolicy" &&
      namespaceOf(doc) === "sandbox" &&
      asArray(doc.spec?.policyTypes).includes("Egress")
  );
  const general = sandboxEgressPolicies.filter(
    (doc) => doc.metadata?.name === "sandbox-egress-public-only"
  );
  const factory = sandboxEgressPolicies.filter(
    (doc) =>
      doc.metadata?.name !== "sandbox-egress-public-only" &&
      isFactoryPolicy(doc)
  );

  const problems: string[] = [];
  for (const doc of docs) {
    if (namespaceOf(doc) !== "sandbox") {
      continue;
    }
    const template = podTemplateOf(doc);
    if (!template) {
      continue;
    }
    const labels = asRecord(asRecord(template.metadata).labels);
    const matchesGeneral = general.some((pol) =>
      selectorMatches(asRecord(pol.spec?.podSelector), labels)
    );
    const matchesFactory = factory.some((pol) =>
      selectorMatches(asRecord(pol.spec?.podSelector), labels)
    );
    if (matchesGeneral && matchesFactory) {
      problems.push(
        `${refOf(doc)}: selected by both sandbox-egress-public-only and a factory egress policy`
      );
    }
  }
  return uniqueSorted(problems);
};

const collectImageStrings = (value: unknown, out: string[]): void => {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectImageStrings(item, out);
    }
    return;
  }
  if (!Predicate.isObject(value)) {
    return;
  }
  const rec = value as Record<string, unknown>;
  if ("image" in rec) {
    const img = rec.image;
    if (typeof img === "string") {
      out.push(img);
    } else if (Predicate.isObject(img)) {
      const ref = asString((img as Record<string, unknown>).reference);
      if (ref) {
        out.push(ref);
      }
    }
  }
  for (const child of Object.values(rec)) {
    collectImageStrings(child, out);
  }
};

export const checkThirdPartyImageDigests = (
  docs: readonly K8sObject[],
  homelabPrefix: string
): readonly string[] => {
  const problems: string[] = [];
  for (const doc of docs) {
    if (doc.kind === "CustomResourceDefinition") {
      continue;
    }
    const images: string[] = [];
    collectImageStrings(doc, images);
    for (const img of images) {
      if (!img.startsWith(homelabPrefix) && !img.includes("@sha256:")) {
        problems.push(`${refOf(doc)}: ${img} is not pinned by digest`);
      }
    }
  }
  return uniqueSorted(problems);
};

export const checkDeployerCadence = (docs: readonly K8sObject[]): boolean => {
  const deployers = docs.filter(
    (doc) =>
      doc.kind === "CronJob" &&
      doc.metadata?.namespace === "agents" &&
      doc.metadata?.name === "deployer"
  );
  if (deployers.length === 0) {
    return false;
  }
  return deployers.every((doc) => {
    const spec = asRecord(doc.spec);
    const jobSpec = asRecord(asRecord(spec.jobTemplate).spec);
    return (
      spec.schedule === "* * * * *" &&
      spec.concurrencyPolicy === "Forbid" &&
      spec.startingDeadlineSeconds === 20 &&
      jobSpec.activeDeadlineSeconds === 210
    );
  });
};

const TAILNET_HOSTNAME_PATTERN = /^[a-z0-9-]+$/u;

const EXPECTED_PHOTOS_INGRESS_SPEC = {
  defaultBackend: {
    service: { name: "immich-server", port: { number: 2283 } },
  },
  ingressClassName: "tailscale",
  tls: [{ hosts: ["photos"] }],
};

const isNullish = (value: unknown): boolean =>
  value === null || value === undefined;

const isValidPhotosIngress = (
  doc: K8sObject,
  annotations: Record<string, unknown>,
  spec: Record<string, unknown>
): boolean =>
  doc.metadata?.name === "photos" &&
  isDeepStrictEqual(annotations, { "tailscale.com/tags": "tag:photos" }) &&
  isDeepStrictEqual(spec, EXPECTED_PHOTOS_INGRESS_SPEC);

const isValidPhotosService = (
  annotations: Record<string, unknown>,
  spec: Record<string, unknown>
): boolean => {
  const ports = asArray(spec.ports);
  const { externalIPs } = spec;
  return (
    Object.keys(annotations).length === 0 &&
    spec.type === "ClusterIP" &&
    (isNullish(externalIPs) ||
      externalIPs === false ||
      isDeepStrictEqual(externalIPs, [])) &&
    isNullish(spec.loadBalancerClass) &&
    ports.every((port) => isNullish(asRecord(port).nodePort))
  );
};

const isValidTailnetIngress = (
  tags: unknown,
  spec: Record<string, unknown>
): boolean => {
  const hosts = asArray(spec.tls).flatMap((entry) =>
    asArray(asRecord(entry).hosts)
  );
  return (
    tags === "tag:k8s-operator" &&
    hosts.length > 0 &&
    hosts.every(
      (host) => typeof host === "string" && TAILNET_HOSTNAME_PATTERN.test(host)
    ) &&
    hosts.every((host) => host !== "photos")
  );
};

const isValidTailnetService = (
  tags: unknown,
  annotations: Record<string, unknown>
): boolean => {
  const hostname = annotations["tailscale.com/hostname"];
  return (
    tags === "tag:k8s-operator" &&
    typeof hostname === "string" &&
    TAILNET_HOSTNAME_PATTERN.test(hostname) &&
    hostname !== "photos"
  );
};

export const isTailnetValid = (doc: K8sObject): boolean => {
  const annotations = asRecord(doc.metadata?.annotations);
  if (Object.hasOwn(annotations, "tailscale.com/funnel")) {
    return false;
  }
  if (
    doc.kind === "Ingress" &&
    Object.hasOwn(annotations, "tailscale.com/proxy-group") &&
    Object.hasOwn(annotations, "tailscale.com/proxy-class")
  ) {
    return false;
  }
  const rawTags = annotations["tailscale.com/tags"];
  const tags = isNullish(rawTags) || rawTags === false ? "" : rawTags;
  const spec = asRecord(doc.spec);
  if (doc.metadata?.namespace === "photos") {
    if (doc.kind === "Ingress") {
      return isValidPhotosIngress(doc, annotations, spec);
    }
    if (doc.kind === "Service") {
      return isValidPhotosService(annotations, spec);
    }
  }
  if (doc.kind === "Ingress" && spec.ingressClassName === "tailscale") {
    return isValidTailnetIngress(tags, spec);
  }
  if (
    doc.kind === "Service" &&
    (spec.loadBalancerClass === "tailscale" ||
      annotations["tailscale.com/expose"] === "true")
  ) {
    return isValidTailnetService(tags, annotations);
  }
  return tags === "";
};

export const checkTailnetExposure = (
  docs: readonly K8sObject[]
): readonly string[] =>
  uniqueSorted(
    docs
      .filter((doc) => !isTailnetValid(doc))
      .map(
        (doc) =>
          `${doc.kind ?? "Unknown"}/${doc.metadata?.namespace ?? "null"}/${doc.metadata?.name ?? "null"}`
      )
  );

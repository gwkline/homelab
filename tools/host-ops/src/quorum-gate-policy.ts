import { isIPv4 } from "node:net";

import type { QuorumGateFixture } from "./quorum-gate-schema.ts";

type Evidence = QuorumGateFixture["evidence"];
type Server = Evidence["servers"][number];

export interface NodeAddresses {
  readonly ip: string;
  readonly "server-2": string;
  readonly "server-3": string;
  readonly "api-vip": string;
  readonly "cni-ip": string;
}

export interface GateSettings {
  readonly command: "preflight" | "postflight";
  readonly evaluatedAt: string;
  readonly maxAgeHours: number;
  readonly expectedK3sVersion: string;
  readonly expectedDisabled: readonly string[];
  readonly nodeAddresses: NodeAddresses;
}

const REASONS = {
  ADDRESS_INVALID:
    "A server or VIP address is missing, not IPv4, or the pod gateway.",
  ADDRESS_NOT_DISTINCT:
    "The three server addresses and the VIP must all differ.",
  API_ENDPOINTS_UNEXPECTED:
    "Live API destinations after DNAT do not match the voting servers' reserved addresses.",
  API_POLICY_NOT_NARROW:
    "Applied API egress policies differ from the rendered /32 destinations.",
  BACKUP_INCOMPLETE:
    "Backup lacks datastore, token, encryption config, k3s config or unit.",
  BACKUP_MISSING: "No off-host recovery backup is recorded.",
  BACKUP_STALE:
    "Recovery backup is older than the allowed age or future-dated.",
  BACKUP_UNVERIFIED: "Backup is not verified, protected and off-host.",
  CANDIDATE_NOT_ALWAYS_ON: "Server candidate is not approved always-on.",
  CANDIDATE_NOT_APPROVED:
    "Server candidate is not enabled and approved for control-plane and etcd duty.",
  CLUSTER_IDENTITY_MISMATCH: "A server reports a different cluster CA.",
  CONCURRENT_JOINS: "More than one join or learner is in progress.",
  DATASTORE_EXTERNAL: "An external datastore is configured; unsupported here.",
  DATASTORE_UNKNOWN:
    "Datastore mode cannot be established from explicit server evidence.",
  DATA_PATH_UNSUPPORTED: "Server data directory is not the k3s default.",
  DNS_COLOCATED: "Ready CoreDNS replicas share one host.",
  DNS_NOT_HA: "Fewer than two CoreDNS replicas are Ready.",
  ENCRYPTION_NOT_READY:
    "Secrets encryption is not enabled with matching hashes.",
  EVIDENCE_INACCESSIBLE: "A server's evidence could not be read.",
  EVIDENCE_STALE: "Evidence is older than the allowed age or future-dated.",
  FAILED_JOIN: "A server installed or join attempt did not become a member.",
  FAILOVER_UNTESTED: "VIP failover has not passed an approved test.",
  FIRST_SERVER_AMBIGUOUS:
    "Inventory needs exactly one existing server with matching server evidence.",
  HARDWARE_UNVERIFIED:
    "Independent boot, suitable SSD and WAL fsync p99 of 10 ms or less are not all verified.",
  HOST_NOT_READY:
    "Host is not reachable, time-synced, singly routed wired Ethernet with a verified reservation.",
  HOST_UNOBSERVED: "No single observation exists for a server host.",
  IDENTITY_NOT_DISTINCT: "Two servers report the same identity.",
  JOIN_IN_PROGRESS: "A join is still in progress; wait for it to finish.",
  LAYER2_INELIGIBLE: "Same-segment and VRRP eligibility are not verified.",
  LEARNER_PRESENT: "An etcd learner is not a voter yet.",
  MEMBERS_UNKNOWN: "etcd membership or member health is unreadable.",
  MEMBER_UNHEALTHY: "A voting member is stopped or unhealthy.",
  NODE_CONFIG_MISMATCH:
    "node.yaml addresses do not match the reserved server and VIP addresses.",
  PLACEHOLDER_ADDRESSES:
    "node.yaml repeats an address: fine for standalone, blocks HA.",
  REGISTERED_AS_WORKER:
    "Server candidate is already a k3s agent or its k3s role is unknown.",
  REMOTE_FALLBACK_UNVERIFIED:
    "A recent off-LAN API fallback test has not passed (#975).",
  RESTORE_NOT_REHEARSED: "No restore rehearsal has passed.",
  SAN_MISSING: "A server certificate does not cover the API VIP.",
  SERVER_CONFIG_MISMATCH: "Critical flags differ between servers.",
  SERVER_CONFIG_UNSUPPORTED:
    "Critical flags are unknown or differ from the supported repository settings.",
  SERVER_IDENTITY_CHANGED:
    "The first server's identity differs from the backup record.",
  SERVER_NOT_READY: "A server API is not ready.",
  SERVER_SET_UNSUPPORTED:
    "HA needs exactly the existing server plus two server candidates; no other server or fourth voter.",
  TRANSITION_INCOMPLETE:
    "Postflight needs three voting members; the transition is not finished.",
  VERSION_MISMATCH: "A server is not on the pinned k3s version.",
  VIP_NOT_EXCLUSIVE: "VIP exclusivity is not verified.",
  VIP_NOT_SERVING:
    "The VIP does not have exactly one holder answering /readyz.",
  VOLUME_BACKUP_UNVERIFIED: "Workload volume protection is not verified.",
  WINDOW_UNATTENDED: "No attended change window is declared.",
} as const;

export type ReasonCode = keyof typeof REASONS;

export interface Reason {
  readonly code: ReasonCode;
  readonly hostId: string | null;
  readonly message: string;
}

export type Phase =
  | "evidence-blocked"
  | "unsupported"
  | "standalone-sqlite"
  | "single-etcd-member"
  | "two-member-interim"
  | "three-members-unverified"
  | "ha-verified"
  | "degraded-quorum"
  | "quorum-lost";

export type Path =
  | "hold"
  | "retain-single-server"
  | "prepare-both-then-migrate"
  | "continue-transition"
  | "restore-quorum"
  | "operate-three-servers";

type Add = (code: ReasonCode, hostId?: string) => void;

const ETCD_FSYNC_P99_MS = 10;
const BACKUP_PARTS = [
  "datastore",
  "token",
  "encryption-config",
  "k3s-config",
  "systemd-unit",
] as const;

const fresh = (at: string, settings: GateSettings) => {
  const age = Date.parse(settings.evaluatedAt) - Date.parse(at);
  return age >= 0 && age <= settings.maxAgeHours * 3_600_000;
};

const sameSet = (left: readonly string[], right: readonly string[]) => {
  const a = new Set(left);
  const b = new Set(right);
  return a.size === b.size && [...a].every((value) => b.has(value));
};

const only = <T>(values: readonly T[]): T | undefined =>
  values.length === 1 ? values[0] : undefined;

const datastoreMode = ({ access, datastore }: Server) => {
  const { etcdMemberDirectory, externalEndpoint, sqliteStateDb } = datastore;
  if (access !== "ok" || externalEndpoint === "unknown") {
    return "unknown";
  }
  if (externalEndpoint === "set") {
    return "other";
  }
  if (etcdMemberDirectory === "present" && sqliteStateDb === "absent") {
    return "embedded-etcd";
  }
  if (etcdMemberDirectory === "absent" && sqliteStateDb === "present") {
    return "sqlite";
  }
  return "unknown";
};

const topology = ({ inventory, evidence }: QuorumGateFixture) => {
  const first = only(
    inventory.hosts.filter(
      (host) =>
        host.membership === "existing" && host.expectedK3sRole === "server"
    )
  );
  const firstServer = only(
    evidence.servers.filter((server) => server.id === first?.id)
  );
  const candidates = inventory.hosts.filter(
    (host) =>
      host.membership === "candidate" && host.expectedK3sRole === "server"
  );
  return {
    candidateIds: candidates.map((host) => host.id).toSorted(),
    candidates,
    first,
    firstServer,
  };
};

type Topology = ReturnType<typeof topology>;

const checkCandidate = (
  host: Topology["candidates"][number],
  { observed, evidence }: QuorumGateFixture,
  add: Add
) => {
  const { id } = host;
  if (
    host.state !== "enabled" ||
    !host.approvedRoles.includes("control-plane-server") ||
    !host.approvedRoles.includes("etcd")
  ) {
    add("CANDIDATE_NOT_APPROVED", id);
  }
  if (host.availability !== "always-on") {
    add("CANDIDATE_NOT_ALWAYS_ON", id);
  }
  const role = only(observed.hosts.filter((item) => item.id === id))?.k3s.role;
  if (role === "worker" || role === "unknown") {
    add("REGISTERED_AS_WORKER", id);
  }
  const hardware = only(evidence.hardware.filter((item) => item.id === id));
  if (
    hardware?.independentBoot !== "verified" ||
    hardware.ssd !== "suitable" ||
    hardware.walFsyncP99Ms === "unknown" ||
    hardware.walFsyncP99Ms > ETCD_FSYNC_P99_MS
  ) {
    add("HARDWARE_UNVERIFIED", id);
  }
};

const checkHost = (
  id: string,
  { observed }: QuorumGateFixture,
  settings: GateSettings,
  add: Add
) => {
  const seen = only(observed.hosts.filter((host) => host.id === id));
  if (!seen) {
    add("HOST_UNOBSERVED", id);
    return;
  }
  if (!fresh(seen.observedAt, settings)) {
    add("EVIDENCE_STALE", id);
  }
  const { network } = seen;
  if (
    seen.reachable !== true ||
    seen.timeSync !== "synced" ||
    network.connectionType !== "ethernet" ||
    network.dhcpReservation !== "verified" ||
    network.nicCount !== 1 ||
    network.defaultRouteCount !== 1
  ) {
    add("HOST_NOT_READY", id);
  }
};

const checkHosts = (
  fixture: QuorumGateFixture,
  { first, candidates, candidateIds }: Topology,
  settings: GateSettings,
  add: Add
) => {
  if (candidates.length !== 2) {
    add("SERVER_SET_UNSUPPORTED");
  }
  for (const host of candidates) {
    checkCandidate(host, fixture, add);
  }
  for (const id of [...(first ? [first.id] : []), ...candidateIds]) {
    checkHost(id, fixture, settings, add);
  }
};

const supportedConfig = (
  { config }: Server,
  expectedDisabled: readonly string[]
) =>
  config.disable !== "unknown" &&
  sameSet(config.disable, expectedDisabled) &&
  config.secretsEncryption === true &&
  config.clusterCidr === "10.42.0.0/16" &&
  config.serviceCidr === "10.43.0.0/16" &&
  config.clusterDns === "10.43.0.10" &&
  config.clusterDomain === "cluster.local" &&
  config.flannelBackend === "vxlan" &&
  config.disableKubeProxy === false &&
  config.disableCloudController === false &&
  config.disableHelmController === false &&
  config.egressSelectorMode === "agent" &&
  config.embeddedRegistry === false &&
  config.disableNetworkPolicy === false;

const configKey = ({ config }: Server) =>
  JSON.stringify([
    config.disable === "unknown" ? "unknown" : config.disable.toSorted(),
    config.secretsEncryption,
    config.clusterCidr,
    config.serviceCidr,
    config.clusterDns,
    config.clusterDomain,
    config.flannelBackend,
    config.disableKubeProxy,
    config.disableNetworkPolicy,
    config.disableCloudController,
    config.disableHelmController,
    config.egressSelectorMode,
    config.embeddedRegistry,
  ]);

const checkServers = (
  { evidence }: QuorumGateFixture,
  { firstServer }: Topology,
  settings: GateSettings,
  add: Add
) => {
  const identities = evidence.servers.map((server) => server.identityRef);
  if (new Set(identities).size !== identities.length) {
    add("IDENTITY_NOT_DISTINCT");
  }
  for (const server of evidence.servers) {
    if (server.version !== settings.expectedK3sVersion) {
      add("VERSION_MISMATCH", server.id);
    }
    if (!supportedConfig(server, settings.expectedDisabled)) {
      add("SERVER_CONFIG_UNSUPPORTED", server.id);
    }
    if (firstServer && configKey(server) !== configKey(firstServer)) {
      add("SERVER_CONFIG_MISMATCH", server.id);
    }
    if (firstServer && server.clusterCaRef !== firstServer.clusterCaRef) {
      add("CLUSTER_IDENTITY_MISMATCH", server.id);
    }
    if (server.dataDir !== "default") {
      add("DATA_PATH_UNSUPPORTED", server.id);
    }
    if (
      server.encryption.status !== "enabled" ||
      server.encryption.hashesMatch !== true
    ) {
      add("ENCRYPTION_NOT_READY", server.id);
    }
    if (server.ready !== true) {
      add("SERVER_NOT_READY", server.id);
    }
  }
};

const checkRecovery = (
  { evidence }: QuorumGateFixture,
  { firstServer }: Topology,
  settings: GateSettings,
  add: Add
) => {
  const { backup, restoreRehearsal, volumeBackup } = evidence.recovery;
  if (backup) {
    if (!fresh(backup.takenAt, settings)) {
      add("BACKUP_STALE");
    }
    if (
      backup.offHost !== true ||
      backup.protected !== true ||
      backup.verified !== true
    ) {
      add("BACKUP_UNVERIFIED");
    }
    if (!BACKUP_PARTS.every((part) => backup.includes.includes(part))) {
      add("BACKUP_INCOMPLETE");
    }
    if (firstServer && backup.serverIdentityRef !== firstServer.identityRef) {
      add("SERVER_IDENTITY_CHANGED", firstServer.id);
    }
  } else {
    add("BACKUP_MISSING");
  }
  if (restoreRehearsal !== "passed") {
    add("RESTORE_NOT_REHEARSED");
  }
  if (volumeBackup !== "verified") {
    add("VOLUME_BACKUP_UNVERIFIED");
  }
  const fallback = evidence.remoteFallback;
  if (
    fallback.result !== "passed" ||
    fallback.offLan !== true ||
    fallback.testedAt === null ||
    !fresh(fallback.testedAt, settings)
  ) {
    add("REMOTE_FALLBACK_UNVERIFIED");
  }
};

const checkNetwork = (
  { evidence }: QuorumGateFixture,
  { first, candidateIds }: Topology,
  settings: GateSettings,
  add: Add
) => {
  const { network } = evidence;
  const node = settings.nodeAddresses;
  const ids = [...(first ? [first.id] : []), ...candidateIds];
  const addressOf = (id: string) =>
    only(network.serverAddresses.filter((item) => item.id === id))?.address ??
    "";
  const addresses = ids.map(addressOf);
  const all = [...addresses, network.vip];
  if (!all.every((ip) => isIPv4(ip) && ip !== node["cni-ip"])) {
    add("ADDRESS_INVALID");
  }
  if (new Set(all).size !== all.length) {
    add("ADDRESS_NOT_DISTINCT");
  }
  const rendered = [
    node.ip,
    node["server-2"],
    node["server-3"],
    node["api-vip"],
  ];
  if (new Set(rendered).size !== rendered.length) {
    add("PLACEHOLDER_ADDRESSES");
  }
  if (
    node.ip !== addresses[0] ||
    node["api-vip"] !== network.vip ||
    !sameSet([node["server-2"], node["server-3"]], addresses.slice(1))
  ) {
    add("NODE_CONFIG_MISMATCH");
  }
  // The kubernetes Service ClusterIP precedes the node addresses in each policy.
  const cidrs = ["10.43.0.1", ...rendered].map((ip) => `${ip}/32`);
  if (
    network.appliedPolicyCidrs === "unknown" ||
    network.appliedPolicyCidrs.length === 0 ||
    !network.appliedPolicyCidrs.every((policy) => sameSet(policy, cidrs))
  ) {
    add("API_POLICY_NOT_NARROW");
  }
  for (const id of ids) {
    const l2 = only(network.l2.filter((item) => item.id === id));
    if (l2?.sameSegment !== true || l2.vrrpAllowed !== true) {
      add("LAYER2_INELIGIBLE", id);
    }
  }
  if (network.vipExclusivity !== "verified") {
    add("VIP_NOT_EXCLUSIVE");
  }
};

const checkEndpoints = (
  { evidence }: QuorumGateFixture,
  voterIds: readonly string[],
  add: Add
) => {
  const { apiEndpoints, serverAddresses } = evidence.network;
  const expected = serverAddresses
    .filter((item) => voterIds.includes(item.id))
    .map((item) => item.address);
  if (
    apiEndpoints === "unknown" ||
    expected.length !== voterIds.length ||
    !sameSet(apiEndpoints, expected)
  ) {
    add("API_ENDPOINTS_UNEXPECTED");
  }
};

const checkSans = ({ evidence }: QuorumGateFixture, add: Add) => {
  for (const server of evidence.servers) {
    if (
      server.tlsSans === "unknown" ||
      !server.tlsSans.includes(evidence.network.vip)
    ) {
      add("SAN_MISSING", server.id);
    }
  }
};

// Results of the steps that follow the third join. Preflight only warns on them,
// or it would block the very steps that produce them.
const postJoinFailures = (
  fixture: QuorumGateFixture,
  voterIds: readonly string[]
): readonly ReasonCode[] => {
  const failures: ReasonCode[] = [];
  const { network, dns } = fixture.evidence;
  if (
    network.vipHolders === "unknown" ||
    network.vipHolders.length !== 1 ||
    !voterIds.includes(network.vipHolders[0] ?? "") ||
    network.vipReadyz !== "passed"
  ) {
    failures.push("VIP_NOT_SERVING");
  }
  if (network.failoverTest !== "passed") {
    failures.push("FAILOVER_UNTESTED");
  }
  if (dns === "unknown" || dns.readyReplicas < 2) {
    failures.push("DNS_NOT_HA");
  }
  return failures;
};

// Voting members as etcd reports them, once the list can be trusted.
const classifyMembers = (
  members: Exclude<QuorumGateFixture["evidence"]["etcdMembers"], "unknown">,
  serverIds: readonly string[],
  firstId: string,
  candidateIds: readonly string[],
  add: Add
): Phase => {
  const memberIds = new Set(members.map((member) => member.id));
  if (
    !memberIds.has(firstId) ||
    memberIds.size !== members.length ||
    members.some(
      (member) => member.healthy === "unknown" || !serverIds.includes(member.id)
    )
  ) {
    add("MEMBERS_UNKNOWN");
    return "evidence-blocked";
  }
  const voters = members.filter((member) => !member.learner);
  if (
    voters.length > 3 ||
    [...memberIds].some((id) => id !== firstId && !candidateIds.includes(id))
  ) {
    add("SERVER_SET_UNSUPPORTED");
    return "unsupported";
  }
  if (voters.length < members.length) {
    add("LEARNER_PRESENT");
  }
  const healthy = voters.filter(
    (member) => member.started && member.healthy === true
  );
  for (const member of voters.filter((item) => !healthy.includes(item))) {
    add("MEMBER_UNHEALTHY", member.id);
  }
  if (healthy.length < Math.floor(voters.length / 2) + 1) {
    return "quorum-lost";
  }
  if (healthy.length < voters.length) {
    return "degraded-quorum";
  }
  if (voters.length === 1) {
    return "single-etcd-member";
  }
  return voters.length === 2
    ? "two-member-interim"
    : "three-members-unverified";
};

// Membership as etcd reports it, or why it cannot be trusted.
const classify = (
  fixture: QuorumGateFixture,
  { first, firstServer, candidateIds }: Topology,
  settings: GateSettings,
  add: Add
): Phase => {
  const { evidence } = fixture;
  if (!fresh(evidence.collectedAt, settings)) {
    add("EVIDENCE_STALE");
  }
  const serverIds = evidence.servers.map((server) => server.id);
  if (!first || !firstServer || new Set(serverIds).size !== serverIds.length) {
    add("FIRST_SERVER_AMBIGUOUS");
    return "evidence-blocked";
  }
  for (const server of evidence.servers) {
    if (server.access !== "ok") {
      add("EVIDENCE_INACCESSIBLE", server.id);
    }
  }
  const mode = datastoreMode(firstServer);
  const modes = evidence.servers.map(datastoreMode);
  if (modes.includes("other")) {
    add("DATASTORE_EXTERNAL");
    return "unsupported";
  }
  const members = evidence.etcdMembers;
  // A server that failed to join may hold no datastore yet, so only the first
  // server and current members have to show one.
  const memberIds = new Set(
    members === "unknown" ? [] : members.map((member) => member.id)
  );
  if (
    mode === "unknown" ||
    evidence.servers.some(
      (server) =>
        memberIds.has(server.id) && datastoreMode(server) !== "embedded-etcd"
    )
  ) {
    add("DATASTORE_UNKNOWN");
    return "evidence-blocked";
  }
  if (evidence.servers.some((server) => server.access !== "ok")) {
    return "evidence-blocked";
  }
  if (members === "unknown") {
    add("MEMBERS_UNKNOWN");
    return "evidence-blocked";
  }
  if (mode === "sqlite") {
    if (members.length > 0 || evidence.servers.length > 1) {
      add("DATASTORE_UNKNOWN");
      return "evidence-blocked";
    }
    return "standalone-sqlite";
  }
  return classifyMembers(members, serverIds, first.id, candidateIds, add);
};

const checkJoins = (
  { evidence, observed }: QuorumGateFixture,
  candidateIds: readonly string[],
  add: Add
) => {
  const { join, servers } = evidence;
  const members =
    evidence.etcdMembers === "unknown" ? [] : evidence.etcdMembers;
  if (
    join.inProgress.length > 1 ||
    members.filter((member) => member.learner).length > 1
  ) {
    add("CONCURRENT_JOINS");
  }
  const known = new Set([
    ...join.inProgress,
    ...members.map((member) => member.id),
  ]);
  const failed = new Set([
    ...join.failed,
    ...[
      // A lone SQLite server has no member list to appear in.
      ...(members.length === 0 ? servers.slice(1) : servers).map(
        (server) => server.id
      ),
      ...observed.hosts
        .filter(
          (host) => host.k3s.role === "server" && candidateIds.includes(host.id)
        )
        .map((host) => host.id),
    ].filter((id) => !known.has(id)),
  ]);
  for (const id of failed) {
    add("FAILED_JOIN", id);
  }
};

const ALWAYS_FORBIDDEN = [
  "Do not run bootstrap.sh to inspect state.",
  "Do not join two servers at once, stop at two voters, or add a fourth voter for compute.",
  "Do not replay --cluster-init, remove etcd members, or reset automatically.",
  "Do not restore the pre-migration SQLite copy after any server has joined.",
  "Do not read, copy into evidence, or print token or private key contents.",
];

const PHASE_GUIDANCE: Readonly<
  Record<
    Phase,
    {
      readonly checks: readonly string[];
      readonly rollback: string;
      readonly forbidden: readonly string[];
    }
  >
> = {
  "degraded-quorum": {
    checks: [
      "etcdctl member list and endpoint health --cluster with --command-timeout=5s (runbook: Verify HA).",
      "journalctl -u k3s -n 200 --no-pager on the unhealthy server.",
    ],
    forbidden: [
      "Do not restart, drain or reboot a healthy server.",
      "Do not use --cluster-reset: quorum is intact.",
    ],
    rollback:
      "Bring the unhealthy member back and keep the healthy ones running. Replace a permanently lost server only with the reviewed procedure.",
  },
  "evidence-blocked": {
    checks: [
      "Re-collect the missing evidence read-only on the named server, then re-run this gate.",
    ],
    forbidden: ["Do not change any server while its state is unknown."],
    rollback: "Nothing to roll back; make no change.",
  },
  "ha-verified": {
    checks: [
      "KUBECONFIG=~/kubeconfig-homelab kubectl --request-timeout=5s get --raw=/readyz through the VIP and the remote fallback.",
      "KUBECONFIG=~/kubeconfig-homelab node tools/host-ops/src/rebuild-check-main.ts --phase cluster",
    ],
    forbidden: ["Do not disrupt a second server while one is down."],
    rollback:
      "Restart a stopped server and wait for all three to be healthy before another disruption.",
  },
  "quorum-lost": {
    checks: [
      "systemctl status k3s --no-pager on each voting server.",
      "Follow runbook: Recover lost quorum, only after a person confirms the peers cannot return.",
    ],
    forbidden: [
      "Do not reset for a temporary outage.",
      "Do not delete any datastore directory before preserving it.",
    ],
    rollback:
      "Bring stopped members back first. If quorum cannot return, a person fences the peers and follows Recover lost quorum.",
  },
  "single-etcd-member": {
    checks: [
      "kubectl --request-timeout=5s get --raw=/readyz on the first server.",
      "Take an on-demand etcd snapshot and copy it off-host with the token and encryption config.",
    ],
    forbidden: ["Do not return to the pre-migration SQLite copy after a join."],
    rollback:
      "Before any join only: stop k3s and restore the complete pre-migration data, configuration and unit; later writes are lost. If the first server was initialized with etcd, keep it.",
  },
  "standalone-sqlite": {
    checks: [
      "k3s secrets-encrypt status on the server.",
      "test -f /var/lib/rancher/k3s/server/db/state.db and test -d /var/lib/rancher/k3s/server/db/etcd.",
    ],
    forbidden: ["Do not convert until both new servers are prepared."],
    rollback:
      "Make no change. If a conversion fails before any join, restore the complete pre-migration copy.",
  },
  "three-members-unverified": {
    checks: [
      "etcdctl member list and endpoint health --cluster with --command-timeout=5s.",
      "ip -4 addr show on each server for a single VIP holder.",
      "KUBECONFIG=~/kubeconfig-homelab kubectl -n kube-system get pods -l k8s-app=kube-dns -o wide",
    ],
    forbidden: [
      "Do not switch clients to the VIP or call this HA until postflight passes.",
    ],
    rollback:
      "Keep all three members running and fix the failed check. Removing a member is a separate reviewed decision.",
  },
  "two-member-interim": {
    checks: [
      "etcdctl member list and endpoint health --cluster with --command-timeout=5s.",
    ],
    forbidden: [
      "Do not stop, restart or reboot either member: both are needed for quorum.",
      "Do not leave the cluster at two voters after this window.",
    ],
    rollback:
      "Keep both members online and finish the third join. If it cannot be fixed, escalate to a person; do not remove a member to get back to one.",
  },
  unsupported: {
    checks: ["Record how this datastore or membership was created."],
    forbidden: ["Do not apply the three-server runbook to this cluster."],
    rollback: "Make no change; this layout needs its own reviewed plan.",
  },
};

const retainReasons = new Set<ReasonCode>([
  "SERVER_SET_UNSUPPORTED",
  "CANDIDATE_NOT_APPROVED",
  "CANDIDATE_NOT_ALWAYS_ON",
  "HARDWARE_UNVERIFIED",
  "HOST_NOT_READY",
  "HOST_UNOBSERVED",
  "REGISTERED_AS_WORKER",
]);

const choosePath = (
  phase: Phase,
  reasons: readonly Reason[],
  candidateIds: readonly string[]
): Path => {
  if (phase === "evidence-blocked" || phase === "unsupported") {
    return "hold";
  }
  if (phase === "quorum-lost" || phase === "degraded-quorum") {
    return "restore-quorum";
  }
  if (phase === "ha-verified" || phase === "three-members-unverified") {
    return "operate-three-servers";
  }
  if (phase === "two-member-interim") {
    return "continue-transition";
  }
  const unready = reasons.some(
    ({ code, hostId }) =>
      retainReasons.has(code) &&
      (hostId === null || candidateIds.includes(hostId))
  );
  return unready ? "retain-single-server" : "prepare-both-then-migrate";
};

// Stages whose next step does not depend on which server joins next.
const FIXED_STEPS: Partial<Record<Phase | Path, string>> = {
  "degraded-quorum":
    "Restore the unhealthy member before any other disruption.",
  "ha-verified":
    "No transition step remains. Keep off-host recovery evidence current.",
  hold: "Stop. Resolve the listed reasons with read-only collection before any change.",
  "quorum-lost":
    "Bring stopped voting members back. Use Recover lost quorum only if they cannot return.",
  "retain-single-server":
    "Keep one server and admit approved newcomers only as workers. This remains a single point of failure.",
};

const BLOCKED_STEPS: Partial<Record<Phase, string>> = {
  "single-etcd-member":
    "Keep the first server serving and start no join until every reason is cleared.",
  "standalone-sqlite":
    "Clear every reason with both new servers prepared before touching the first.",
  "three-members-unverified":
    "Clear the listed reasons, then re-run this gate.",
  "two-member-interim":
    "Keep both members online, clear the reasons, and finish the third join in this attended window.",
};

const nextStep = (
  phase: Phase,
  path: Path,
  blocked: boolean,
  pendingIds: readonly string[]
): string => {
  const fixed = FIXED_STEPS[path] ?? FIXED_STEPS[phase];
  if (fixed) {
    return fixed;
  }
  if (blocked) {
    return BLOCKED_STEPS[phase] ?? "Clear every listed reason.";
  }
  if (phase === "three-members-unverified") {
    return "Finish Keepalived, CoreDNS HA and the failover drill from the runbook, then run postflight.";
  }
  if (phase === "standalone-sqlite") {
    return "A person converts the first server to embedded etcd (runbook: Migrate an existing SQLite server), then re-runs preflight.";
  }
  const [next = "the remaining server"] = pendingIds;
  return phase === "two-member-interim"
    ? `Join ${next} now, alone, in this attended window.`
    : `The first member is verified. Join ${next} only, then re-run preflight.`;
};

// What only applies once the datastore has reached a given stage.
const checkStage = (
  fixture: QuorumGateFixture,
  phase: Phase,
  voterIds: readonly string[],
  add: Add
) => {
  const { join } = fixture.evidence;
  if (phase !== "standalone-sqlite") {
    checkSans(fixture, add);
  }
  if (phase === "three-members-unverified") {
    checkEndpoints(fixture, voterIds, add);
    return;
  }
  if (phase === "single-etcd-member" || phase === "two-member-interim") {
    checkEndpoints(fixture, voterIds, add);
  } else if (phase !== "standalone-sqlite") {
    return;
  }
  if (!join.attendedWindow) {
    add("WINDOW_UNATTENDED");
  }
  if (join.inProgress.length > 0) {
    add("JOIN_IN_PROGRESS");
  }
};

export const evaluateQuorumGate = (
  fixture: QuorumGateFixture,
  settings: GateSettings
) => {
  const found = new Map<string, Reason>();
  const add: Add = (code, hostId) => {
    found.set(`${code}/${hostId ?? ""}`, {
      code,
      hostId: hostId ?? null,
      message: REASONS[code],
    });
  };
  const notes = new Map<string, Reason>();
  const warn: Add = (code, hostId) => {
    notes.set(code, {
      code,
      hostId: hostId ?? null,
      message: REASONS[code],
    });
  };
  const layout = topology(fixture);
  let phase = classify(fixture, layout, settings, add);
  const members =
    fixture.evidence.etcdMembers === "unknown"
      ? []
      : fixture.evidence.etcdMembers;
  const voterIds = members
    .filter((member) => !member.learner)
    .map((member) => member.id);

  checkJoins(fixture, layout.candidateIds, add);
  checkHosts(fixture, layout, settings, add);
  checkServers(fixture, layout, settings, add);
  checkRecovery(fixture, layout, settings, add);
  checkNetwork(fixture, layout, settings, add);
  checkStage(fixture, phase, voterIds, add);
  const outcomes =
    phase === "three-members-unverified"
      ? postJoinFailures(fixture, voterIds)
      : [];
  for (const code of outcomes) {
    (settings.command === "postflight" ? add : warn)(code);
  }
  if (
    phase === "three-members-unverified" &&
    found.size === 0 &&
    outcomes.length === 0
  ) {
    phase = "ha-verified";
  }
  const { dns } = fixture.evidence;
  if (dns !== "unknown" && dns.readyReplicas >= 2 && dns.readyNodes < 2) {
    warn("DNS_COLOCATED");
  }

  // Decided first: an unfinished transition is no obstacle to its next step.
  const obstructed = found.size > 0;
  if (
    settings.command === "postflight" &&
    !obstructed &&
    phase !== "ha-verified"
  ) {
    add("TRANSITION_INCOMPLETE");
  }

  const reasons = [...found.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b, "en"))
    .map(([, reason]) => reason);
  const blocked = reasons.length > 0;
  const path = choosePath(phase, reasons, layout.candidateIds);
  const guidance = PHASE_GUIDANCE[phase];
  return {
    evaluatedAt: settings.evaluatedAt,
    forbiddenActions: [...ALWAYS_FORBIDDEN, ...guidance.forbidden],
    nextStep: nextStep(
      phase,
      path,
      obstructed,
      layout.candidateIds.filter((id) => !voterIds.includes(id))
    ),
    operatorChecks: guidance.checks,
    path,
    phase,
    reasons,
    rollback: guidance.rollback,
    schemaVersion: "1" as const,
    status: blocked ? ("blocked" as const) : ("ready" as const),
    votingMembers: voterIds.toSorted(),
    warnings: [...notes.values()],
  };
};

export type QuorumGateReport = ReturnType<typeof evaluateQuorumGate>;

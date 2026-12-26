import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isIPv4 } from "node:net";
import nodePath from "node:path";

import { Console, Effect, FileSystem, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { DESKTOP_POD, GIB, readConfig, RESERVED_PORTS } from "./config.ts";
import type { Config } from "./config.ts";
import { hostError } from "./error.ts";
import {
  absent,
  ancestors,
  command,
  freeBytes,
  main,
  output,
  resolveExistingPrefix,
  run,
  syscall,
} from "./host.ts";
import {
  appArmorProfile,
  backupStaging,
  backupTimer,
  backupUnit,
  guest,
  json,
  LIB,
  network,
  ROOT,
  RUNTIME,
  unitPrelude,
  vmUnit,
} from "./render.ts";
import { INHIBIT, ipv4Network, mount, UNIT } from "./runtime.ts";

const DOCKER_VERSION = "5:29.10.0-1~ubuntu.24.04~noble";
const IMAGE = "noble-server-cloudimg-amd64.img";
const VM_USER = "work-dockervm";
const PROXY_USER = "work-docker-proxy";
const NOLOGIN = "/usr/sbin/nologin";
const { dirname, isAbsolute, join, normalize, relative, resolve } = nodePath;

const inside = (base: string, file: string) => {
  const rel = relative(base, file);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
};

const symlink = (path: string) =>
  absent(path).pipe(
    Effect.flatMap((missing) =>
      missing
        ? Effect.succeed(false)
        : syscall(() => lstat(path)).pipe(
            Effect.map((info) => info.isSymbolicLink())
          )
    )
  );

const validSshKey = (text: string) => {
  if (/[\n\r]/u.test(text)) {
    return false;
  }
  const [kind, data, , extra] = text.trim().split(/\s+/u);
  if (
    kind !== "ssh-ed25519" ||
    !data ||
    extra !== undefined ||
    !/^[\dA-Za-z+/]{68}$/u.test(data)
  ) {
    return false;
  }
  return Buffer.from(data, "base64")
    .subarray(0, 19)
    .equals(
      Buffer.concat([
        Buffer.from([0, 0, 0, 11]),
        Buffer.from("ssh-ed25519"),
        Buffer.from([0, 0, 0, 32]),
      ])
    );
};

const checkBudget = Effect.fnUntraced(function* checkBudget(config: Config) {
  if (
    !/^(?:urn:uuid:)?\{?(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\}?$/iu.test(
      config.uuid
    ) ||
    !isIPv4(config.address) ||
    config.address === "0.0.0.0" ||
    !ipv4Network(config.pod_cidr)
  ) {
    return yield* Effect.fail(
      hostError("invalid filesystem UUID or IPv4 configuration")
    );
  }
  if (
    config.docker_version !== DOCKER_VERSION ||
    !/^[a-f\d]{64}$/u.test(config.docker_key_sha256)
  ) {
    return yield* Effect.fail(hostError("unverified Docker package/key pin"));
  }
  if (
    config.sources.length === 0 ||
    ![2, 4].includes(config.cpus) ||
    config.memory_mib < 4096 ||
    config.memory_mib > 8192
  ) {
    return yield* Effect.fail(
      hostError("invalid source/resource configuration")
    );
  }
  if (
    ![32, 64].includes(config.disk_gib) ||
    config.start_gib < 35 ||
    config.stop_gib < 25
  ) {
    return yield* Effect.fail(
      hostError("invalid independent filesystem budget")
    );
  }
  if (
    config.pod_name !== undefined &&
    !["work-t3code-0", DESKTOP_POD].includes(config.pod_name)
  ) {
    return yield* Effect.fail(hostError("invalid work pod identity"));
  }
  const reserve = config.host_reserve_gib ?? 0;
  if (config.pod_name === DESKTOP_POD && (reserve < 35 || reserve > 256)) {
    return yield* Effect.fail(
      hostError("desktop VM requires a bounded host reserve")
    );
  }
});

const checkSsh = Effect.fnUntraced(function* checkSsh(config: Config) {
  if (config.ssh_port === undefined || config.ssh_port === null) {
    return;
  }
  if (config.pod_name !== DESKTOP_POD || config.ssh_port !== 2222) {
    return yield* Effect.fail(
      hostError("SSH is restricted to the desktop work VM")
    );
  }
  if (!validSshKey(config.ssh_public_key ?? "")) {
    return yield* Effect.fail(hostError("invalid desktop SSH public key"));
  }
  const authority = yield* resolveExistingPrefix(
    join(config.mount, "authority/server")
  );
  for (const file of [
    config.ssh_host_private_key,
    config.ssh_host_public_key,
  ]) {
    if (
      !file ||
      !isAbsolute(file) ||
      (yield* symlink(file)) ||
      !inside(authority, yield* resolveExistingPrefix(file))
    ) {
      return yield* Effect.fail(
        hostError("SSH host identity outside dedicated authority directory")
      );
    }
  }
});

const checkSources = Effect.fnUntraced(function* checkSources(config: Config) {
  const base = yield* resolveExistingPrefix(resolve(config.mount));
  for (const { guest: path, host } of config.sources) {
    for (const item of [host, path]) {
      if (
        !isAbsolute(item) ||
        item.split("/").includes("..") ||
        /[\n\r\t ,]/u.test(item)
      ) {
        return yield* Effect.fail(hostError("unsafe literal export path"));
      }
    }
    const actual = yield* resolveExistingPrefix(host);
    if (!inside(base, actual)) {
      return yield* Effect.fail(
        hostError("export outside intended filesystem")
      );
    }
    if (
      ![
        "/data/repos/",
        "/home/node/.t3/worktrees/",
        "/data/docker-runtime-probes/",
      ].some((prefix) => path.startsWith(prefix))
    ) {
      return yield* Effect.fail(
        hostError("authentication/state or unapproved source export forbidden")
      );
    }
    const expected = inside("/data", path)
      ? join(base, "work-t3code/data", relative("/data", path))
      : join(base, "work-t3code/t3state", relative("/home/node/.t3", path));
    if (actual !== (yield* resolveExistingPrefix(expected))) {
      return yield* Effect.fail(
        hostError("host/guest source mapping mismatch")
      );
    }
    for (const ancestor of [normalize(host), ...ancestors(normalize(host))]) {
      if (yield* symlink(ancestor)) {
        return yield* Effect.fail(
          hostError("symlinked source ancestry forbidden")
        );
      }
      if (ancestor === normalize(config.mount)) {
        break;
      }
    }
  }
});

export const checked = Effect.fnUntraced(function* checked(config: Config) {
  yield* checkBudget(config);
  yield* checkSsh(config);
  yield* checkSources(config);
  const bridges = new Set<number>();
  for (const [key, bridge] of Object.entries(config.ports)) {
    const port = Number(key);
    if (String(port) !== key || !Number.isInteger(port)) {
      return yield* Effect.fail(
        hostError("noncanonical literal port identifier")
      );
    }
    if (
      port < 1024 ||
      port > 65_535 ||
      RESERVED_PORTS.includes(port) ||
      !Number.isInteger(bridge) ||
      bridge < 40_000 ||
      bridge >= 40_100 ||
      bridges.has(bridge)
    ) {
      return yield* Effect.fail(
        hostError("invalid bounded service-port mapping")
      );
    }
    bridges.add(bridge);
  }
  return config;
});

export const grantTraversal = Effect.fnUntraced(function* grantTraversal(
  config: Pick<Config, "mount" | "sources">,
  vmUid: number,
  grant: (parent: string) => ReturnType<typeof run> = (parent) =>
    run("setfacl", ["-m", `u:${vmUid}:x`, parent])
) {
  const fs = yield* FileSystem.FileSystem;
  const granted: string[] = [];
  for (const entry of config.sources) {
    for (const parent of ancestors(entry.host)) {
      if (parent === config.mount) {
        break;
      }
      const info = yield* fs.stat(parent);
      if (info.mode % 2 === 0) {
        yield* grant(parent);
        granted.push(parent);
      }
    }
  }
  return granted;
});

const write = Effect.fnUntraced(function* write(
  path: string,
  content: string,
  mode = 0o600,
  group?: number
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dirname(path), { recursive: true });
  yield* fs.writeFileString(path, content, { mode });
  yield* fs.chmod(path, mode);
  if (group !== undefined) {
    yield* fs.chown(path, 0, group);
  }
});

const verifyImage = Effect.fnUntraced(function* verifyImage(cache: string) {
  const fs = yield* FileSystem.FileSystem;
  const sums = join(cache, "SHA256SUMS");
  yield* run("gpgv", [
    "--keyring",
    "/usr/share/keyrings/ubuntu-cloudimage-keyring.gpg",
    join(cache, "SHA256SUMS.gpg"),
    sums,
  ]);
  const lines = yield* fs.readFileString(sums);
  const expected = lines
    .split(/\r?\n/u)
    .map((line) => line.trim().split(/\s+/u))
    .find((fields) => fields.at(-1)?.replace(/^\*/u, "") === IMAGE)?.[0];
  const digest = yield* Stream.runFold(
    fs.stream(join(cache, IMAGE)),
    () => createHash("sha256"),
    (hash, bytes) => hash.update(bytes)
  );
  if (digest.digest("hex") !== expected) {
    return yield* Effect.fail(hostError("signed cloud-image content mismatch"));
  }
});

const account = Effect.fnUntraced(function* account(
  user: string,
  group?: string
) {
  const spawner = yield* ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    command("getent", ["passwd", user], { stdout: "ignore" })
  );
  if (code === 2) {
    yield* run("useradd", [
      "--system",
      "--user-group",
      "--no-create-home",
      "--home-dir",
      "/nonexistent",
      "--shell",
      NOLOGIN,
      ...(group ? ["--groups", group] : []),
      user,
    ]);
  }
  const fields = (yield* output("getent", ["passwd", user])).split(":");
  const [uid, gid] = fields.slice(2, 4);
  const [shell] = fields.slice(6);
  if (!uid || !gid || !/^\d+$/u.test(uid) || !/^\d+$/u.test(gid)) {
    return yield* Effect.fail(hostError("cannot resolve service account"));
  }
  return { gid: Number(gid), shell, uid: Number(uid) };
});

const prepareBackupStaging = Effect.fnUntraced(function* prepareBackupStaging(
  config: Config,
  group: number
) {
  const fs = yield* FileSystem.FileSystem;
  const staging = backupStaging(config);
  if (yield* absent(staging)) {
    yield* fs.makeDirectory(staging, { mode: 0o710 });
  }
  const info = yield* syscall(() => lstat(staging));
  if (!info.isDirectory() || info.uid !== 0) {
    return yield* hostError(
      "Work VM backup staging must be a root-owned directory"
    );
  }
  yield* fs.chown(staging, 0, group);
  yield* fs.chmod(staging, 0o710);
});

const install = Effect.fnUntraced(function* install(
  config: Config,
  raw: string,
  source: string
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  yield* checked(config);
  const base = yield* mount(config);
  const node = yield* output("/usr/bin/node", ["--version"]);
  if (!/^v(?:2[4-9]|[3-9]\d)\./u.test(node)) {
    return yield* Effect.fail(
      hostError("host requires Node.js 24 or newer at /usr/bin/node")
    );
  }
  const runtime = yield* fs.readFileString(join(source, "runtime.mjs"));
  const backup = yield* fs.readFileString(join(source, "backup.mjs"));
  yield* fs.makeDirectory(dirname(INHIBIT), { recursive: true });
  const vm = join(base, "vm");
  const disk = join(vm, "disk.qcow2");
  const initialGib = config.disk_gib === 32 ? 60 : 104;
  if (
    !(yield* fs.exists(disk)) &&
    (yield* freeBytes(base)) < initialGib * GIB
  ) {
    return yield* Effect.fail(
      hostError("initial independent filesystem budget insufficient")
    );
  }
  const cache = join(base, "image-cache");
  yield* verifyImage(cache);
  if (
    (yield* spawner.exitCode(
      command("systemctl", ["is-active", "--quiet", UNIT])
    )) === 0
  ) {
    return yield* Effect.fail(
      hostError("stop the guest before changing configuration")
    );
  }
  const vmUser = yield* account(VM_USER, "kvm");
  const proxyUser = yield* account(PROXY_USER);
  const [kvmGid] = (yield* output("getent", ["group", "kvm"]))
    .split(":")
    .slice(2);
  const allowed = new Set([String(vmUser.gid), kvmGid]);
  const groups = new Set((yield* output("id", ["-G", VM_USER])).split(/\s+/u));
  if (
    !kvmGid ||
    vmUser.shell !== NOLOGIN ||
    groups.size !== allowed.size ||
    [...groups].some((gid) => !allowed.has(gid))
  ) {
    return yield* Effect.fail(
      hostError("existing VM account has unexpected login/groups")
    );
  }
  yield* grantTraversal(config, vmUser.uid);
  const authority = join(base, "authority");
  const serverDir = join(authority, "server");
  yield* fs.chown(authority, 0, proxyUser.gid);
  yield* fs.chmod(authority, 0o710);
  yield* fs.chown(serverDir, 0, proxyUser.gid);
  yield* fs.chmod(serverDir, 0o750);
  const serverPath = yield* resolveExistingPrefix(serverDir);
  const serverFiles = [config.server_ca, config.server_cert, config.server_key];
  if (
    config.ssh_port &&
    config.ssh_host_private_key &&
    config.ssh_host_public_key
  ) {
    serverFiles.push(config.ssh_host_private_key, config.ssh_host_public_key);
  }
  for (const file of serverFiles) {
    if (!inside(serverPath, yield* resolveExistingPrefix(resolve(file)))) {
      return yield* Effect.fail(
        hostError("server leaf path outside dedicated authority directory")
      );
    }
    yield* fs.chown(file, 0, proxyUser.gid);
    yield* fs.chmod(file, 0o440);
  }
  yield* fs.makeDirectory(vm, { mode: 0o700, recursive: true });
  yield* fs.chown(vm, vmUser.uid, vmUser.gid);
  yield* prepareBackupStaging(config, vmUser.gid);
  const backing = join(vm, "base.qcow2");
  if (!(yield* fs.exists(backing))) {
    yield* fs.copyFile(join(cache, IMAGE), backing);
  }
  yield* fs.makeDirectory(ROOT, { mode: 0o755, recursive: true });
  yield* fs.makeDirectory(LIB, { mode: 0o755, recursive: true });
  yield* write(join(LIB, "runtime.mjs"), runtime, 0o644);
  yield* write(join(LIB, "backup.mjs"), backup, 0o644);
  yield* write(join(ROOT, "vm.json"), raw, 0o640, vmUser.gid);
  yield* write(join(ROOT, "watch.json"), raw);
  yield* write(join(ROOT, "proxy.json"), raw, 0o640, proxyUser.gid);
  yield* write(
    join(ROOT, "nftables.conf"),
    network(config, vmUser.uid, proxyUser.uid)
  );
  const units = "/etc/systemd/system";
  yield* write(join(units, UNIT), vmUnit(config));
  yield* write(join(units, "work-docker-backup.service"), backupUnit(config));
  yield* write(join(units, "work-docker-backup.timer"), backupTimer);
  yield* write(
    join(units, "work-docker-watch.service"),
    `${unitPrelude("Fail-closed work pod source identity", config)}[Service]
ExecStart=${RUNTIME} watch ${ROOT}/watch.json
Restart=always
RestartSec=3
NoNewPrivileges=yes
CapabilityBoundingSet=CAP_NET_ADMIN
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
MemoryMax=128M
TasksMax=32
[Install]
WantedBy=multi-user.target
`
  );
  yield* write(
    join(units, "work-docker-proxy.service"),
    `${unitPrelude("Authenticated fixed guest-service port relay", config)}[Service]
User=${PROXY_USER}
Group=${PROXY_USER}
ExecStart=${RUNTIME} proxy ${ROOT}/proxy.json
Restart=on-failure
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadOnlyPaths=${config.server_ca} ${config.server_cert} ${config.server_key}
MemoryMax=128M
TasksMax=64
RestrictAddressFamilies=AF_INET AF_UNIX
[Install]
WantedBy=multi-user.target
`
  );
  yield* write(
    join(units, "work-docker-guard.service"),
    `[Unit]
Description=Stop and inhibit work VM on filesystem pressure
[Service]
Type=oneshot
ExecStart=${RUNTIME} guard ${ROOT}/watch.json
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ReadWritePaths=/var/lib/work-docker-vm
`
  );
  yield* write(
    join(units, "work-docker-guard.timer"),
    "[Unit]\nDescription=Work VM filesystem pressure check\n[Timer]\nOnBootSec=5s\nOnUnitActiveSec=2s\nAccuracySec=1s\n[Install]\nWantedBy=timers.target\n"
  );
  yield* write(
    join(units, "work-docker-network.service"),
    `[Unit]
Description=Work VM dedicated nftables table
Before=work-dockervm.service work-docker-watch.service work-docker-proxy.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f ${ROOT}/nftables.conf
CapabilityBoundingSet=CAP_NET_ADMIN
NoNewPrivileges=yes
[Install]
WantedBy=multi-user.target
`
  );
  const profile = "/etc/apparmor.d/work-dockervm";
  yield* write(profile, appArmorProfile(config));
  const userData = join(vm, "user-data");
  const metaData = join(vm, "meta-data");
  const networkConfig = join(vm, "network-config");
  yield* write(userData, yield* guest(config));
  yield* write(
    metaData,
    json({ "instance-id": config.instance_id, "local-hostname": "work-docker" })
  );
  yield* write(
    networkConfig,
    json({
      ethernets: {
        eth0: {
          addresses: ["10.0.2.15/24"],
          match: { macaddress: "52:54:00:77:00:01" },
          nameservers: { addresses: ["1.1.1.1", "9.9.9.9"] },
          routes: [{ to: "default", via: "10.0.2.2" }],
          "set-name": "eth0",
        },
      },
      version: 2,
    })
  );
  if (!(yield* fs.exists(disk))) {
    yield* run("qemu-img", [
      "create",
      "-f",
      "qcow2",
      "-F",
      "qcow2",
      "-b",
      backing,
      disk,
      `${config.disk_gib}G`,
    ]);
    yield* fs.chown(disk, vmUser.uid, vmUser.gid);
  }
  const seed = join(vm, "seed.iso");
  yield* run("cloud-localds", [
    `--network-config=${networkConfig}`,
    seed,
    userData,
    metaData,
  ]);
  for (const file of [backing, seed]) {
    yield* fs.chown(file, 0, vmUser.gid);
    yield* fs.chmod(file, 0o440);
  }
  yield* run("apparmor_parser", ["-r", profile]);
  yield* run("systemctl", ["daemon-reload"]);
  yield* Console.log(
    "private configuration installed; start/verification remains explicit"
  );
});

const usage = "Usage: install.mjs CONFIG";
const installMain = Effect.gen(function* installMain() {
  const [file, extra] = process.argv.slice(2);
  if (file === "--help" || file === "-h") {
    return yield* Console.log(usage);
  }
  if (!file || extra !== undefined) {
    return yield* Effect.fail(hostError(usage));
  }
  const { config, text } = yield* readConfig(file);
  yield* install(config, text, import.meta.dirname);
});

main(import.meta.url, installMain);

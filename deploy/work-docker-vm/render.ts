import { isIPv4 } from "node:net";

import { Effect, FileSystem, Schema } from "effect";

import type { Config } from "./config.ts";
import { hostError } from "./error.ts";

export const ROOT = "/etc/work-docker-vm";
export const LIB = "/usr/local/lib/work-docker-vm";
export const RUNTIME = `/usr/bin/node ${LIB}/runtime.mjs`;
export const BACKUP_ENV = `${ROOT}/backup.env`;
export const BACKUP_PASSWORD = `${ROOT}/restic-password`;
export const BACKUP_IMAGE = "work-docker-vm.qcow2";
export const backupStaging = (config: Pick<Config, "mount">) =>
  `${config.mount}/backup-staging`;

export const backupUnit = (config: Pick<Config, "mount">) => `[Unit]
Description=Back up the Work Docker VM offsite
ConditionPathExists=${BACKUP_ENV}
ConditionPathIsMountPoint=${config.mount}
RequiresMountsFor=${config.mount}
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=${BACKUP_ENV}
ExecStart=/usr/bin/node ${LIB}/backup.mjs
TimeoutStartSec=24h
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=${backupStaging(config)}
Nice=10
`;

export const backupTimer = `[Unit]
Description=Daily Work Docker VM offsite backup

[Timer]
OnCalendar=*-*-* 02:30:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
`;

export const unitPrelude = (description: string, config: Config) =>
  `[Unit]\nDescription=${description}\nRequiresMountsFor=${config.mount}\nConditionPathIsMountPoint=${config.mount}\nAfter=network-online.target work-docker-network.service\nRequires=work-docker-network.service\n\n`;

export const network = (config: Config, vmUid: number, proxyUid: number) => {
  const bridges = Object.values(config.ports).join(", ");
  if (!config.local_ips.every(isIPv4)) {
    throw hostError("invalid local IPv4 address");
  }
  const local = config.local_ips.join(", ");
  const ingressPorts =
    config.ssh_port === 2222 ? "2376, 2377, 2222" : "2376, 2377";
  const sshReply =
    config.ssh_port === 2222
      ? "   ip daddr @work_pod tcp sport 2222 ct direction reply ct state established accept\n"
      : "";
  return `add table inet work_docker
delete table inet work_docker
table inet work_docker {
 set work_pod { type ipv4_addr; flags timeout; timeout 15s; }
 set bridge_ports { type inet_service; elements = { ${bridges} }; }
 set private4 { type ipv4_addr; flags interval; elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4 }; }
 set local4 { type ipv4_addr; elements = { ${local} }; }
 chain input { type filter hook input priority -10; policy accept;
   ip daddr ${config.address} tcp dport { ${ingressPorts} } ip saddr @work_pod accept
   ip daddr ${config.address} tcp dport { ${ingressPorts} } drop
 }
 chain output { type filter hook output priority -10; policy accept;
   ip daddr 127.0.0.1 tcp dport @bridge_ports meta skuid != ${proxyUid} reject
   meta skuid ${proxyUid} jump proxy_out
   meta skuid ${vmUid} jump vm_out
 }
 chain proxy_out {
   ip daddr 127.0.0.1 tcp dport @bridge_ports ct state new,established ct mark set 0x5744 accept
   ip daddr @work_pod tcp sport 2377 ct direction reply ct state established accept
   reject
 }
 chain vm_out {
   ip daddr @work_pod tcp sport 2376 ct direction reply ct state established accept
${sshReply}   ip daddr 127.0.0.1 tcp sport @bridge_ports ct direction reply ct state established ct mark 0x5744 accept
   ip daddr @private4 reject
   ip daddr @local4 reject
   udp dport 53 accept
   tcp dport { 53, 80, 443 } accept
   reject
 }
}
`;
};

export const vmUnit = (config: Config) => {
  const binds = config.sources
    .map(
      (source, index) =>
        `BindReadOnlyPaths=${source.host}:/run/work-dockervm/exports/${index}\n`
    )
    .join("");
  return `${unitPrelude("Isolated work Docker KVM guest", config)}[Service]
Type=simple
User=work-dockervm
Group=work-dockervm
SupplementaryGroups=kvm
RuntimeDirectory=work-dockervm
RuntimeDirectoryMode=0700
ExecStart=${RUNTIME} start ${ROOT}/vm.json
ExecStop=${RUNTIME} powerdown ${ROOT}/vm.json
Restart=no
KillMode=control-group
TimeoutStopSec=25
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=no
PrivateMounts=yes
DevicePolicy=closed
DeviceAllow=/dev/kvm rw
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictNamespaces=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET
AppArmorProfile=work-dockervm
ReadWritePaths=${config.mount}/vm ${backupStaging(config)} /run/work-dockervm
ReadOnlyPaths=${config.mount}/vm/base.qcow2 ${config.mount}/vm/seed.iso
${binds}MemoryMax=10G
MemorySwapMax=0
CPUQuota=${config.cpus * 100}%
TasksMax=128
LimitNOFILE=4096
LimitCORE=0
IOReadBandwidthMax=/dev/disk/by-uuid/${config.uuid} 120M
IOWriteBandwidthMax=/dev/disk/by-uuid/${config.uuid} 60M
StandardOutput=append:${config.mount}/vm/runtime.log
StandardError=append:${config.mount}/vm/runtime.log

[Install]
WantedBy=multi-user.target
`;
};

export const appArmorProfile = (config: Config) => {
  const sourceRules = config.sources
    .map((source) => ` ${source.host}/ r,\n ${source.host}/** r,\n`)
    .join("");
  return `#include <tunables/global>
profile work-dockervm flags=(attach_disconnected) {
 #include <abstractions/base>
 /usr/bin/node ix,
 /usr/bin/stat ix,
 /usr/bin/findmnt ix,
 /usr/bin/qemu-system-x86_64 ix,
 /usr/lib/** mr,
 /usr/local/lib/work-docker-vm/** r,
 /usr/local/lib/work-docker-vm/ r,
 /usr/share/qemu/** r,
 /usr/share/seabios/** r,
 /usr/share/OVMF/** r,
 /etc/work-docker-vm/vm.json r,
 /etc/localtime r,
 /proc/** r,
 /sys/devices/system/** r,
 /sys/devices/virtual/** r,
 /dev/kvm rw,
 /dev/disk/by-uuid/* r,
 /run/udev/data/* r,
 /dev/null rw,
 /dev/urandom r,
 /run/work-dockervm/ r,
 /run/work-dockervm/qmp.sock rw,
 /run/work-dockervm/exports/ r,
 /run/work-dockervm/exports/** r,
 ${config.mount}/ r,
 ${config.mount}/vm/ rw,
 ${config.mount}/vm/** rwk,
 ${backupStaging(config)}/capture-*/${BACKUP_IMAGE} rwk,
 /var/lib/work-docker-vm/ r,
 /var/lib/work-docker-vm/inhibited r,
${sourceRules} network inet stream,
 network inet dgram,
 network unix stream,
 deny capability,
}
`;
};

const DOCKER_SERVICE =
  "[Unit]\nAfter=network-online.target containerd.service\nWants=network-online.target\nRequires=containerd.service\n[Service]\nType=notify\nExecStart=/usr/bin/dockerd --config-file=/etc/docker/daemon.json\nRestart=on-failure\nTimeoutStartSec=0\nDelegate=yes\nKillMode=process\n[Install]\nWantedBy=multi-user.target\n";
const SSH_CONFIG =
  "PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nAllowUsers workvm\n";
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

export const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const guest = Effect.fnUntraced(function* guest(config: Config) {
  const fs = yield* FileSystem.FileSystem;
  const files: {
    content: string;
    encoding: string;
    path: string;
    permissions: string;
  }[] = [];
  const add = (path: string, content: string, permissions = "0644") => {
    files.push({
      content: Buffer.from(content).toString("base64"),
      encoding: "b64",
      path,
      permissions,
    });
  };
  for (const [path, target] of [
    [config.server_ca, "ca.pem"],
    [config.server_cert, "cert.pem"],
    [config.server_key, "key.pem"],
  ] as const) {
    add(`/etc/docker/tls/${target}`, yield* fs.readFileString(path), "0600");
  }
  add(
    "/etc/docker/daemon.json",
    json({
      hosts: ["unix:///var/run/docker.sock", "tcp://0.0.0.0:2376"],
      "log-driver": "local",
      "log-opts": { "max-file": "3", "max-size": "10m" },
      tls: true,
      tlscacert: "/etc/docker/tls/ca.pem",
      tlscert: "/etc/docker/tls/cert.pem",
      tlskey: "/etc/docker/tls/key.pem",
      tlsverify: true,
    })
  );
  add("/etc/systemd/system/docker.service", DOCKER_SERVICE);
  const fstab = config.sources
    .map(
      (source, index) =>
        `source${index} ${source.guest} 9p trans=virtio,version=9p2000.L,cache=none,ro,nodev,nosuid,msize=1048576 0 0\n`
    )
    .join("");
  add("/etc/fstab.work-sources", fstab);
  const sshPackage = config.ssh_port ? " openssh-server" : "";
  const setup = `#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl gpg${sshPackage}
mkdir -p /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
printf '%s  %s\\n' '${config.docker_key_sha256}' /etc/apt/keyrings/docker.asc | sha256sum -c -
printf '%s\\n' 'deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable' > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y --no-install-recommends docker-ce=${config.docker_version} docker-ce-cli=${config.docker_version} containerd.io
systemctl disable --now docker.socket || true
${config.sources
  .map((source) => `mkdir -p ${shellQuote(source.guest)}\n`)
  .join(
    ""
  )}cat /etc/fstab.work-sources >> /etc/fstab\nmodprobe 9pnet_virtio\nmount -a\nsystemctl daemon-reload\nsystemctl enable --now docker.service\n`;
  add("/usr/local/sbin/setup-work-docker", setup, "0700");
  const user = {
    disable_root: true,
    runcmd: [["/usr/local/sbin/setup-work-docker"]],
    ssh_pwauth: false,
    write_files: files,
  };
  if (!config.ssh_port) {
    return `#cloud-config\n${json(user)}`;
  }
  if (!(
    config.ssh_host_private_key &&
    config.ssh_host_public_key &&
    config.ssh_public_key
  )) {
    return yield* Effect.fail(hostError("missing desktop SSH identity"));
  }
  const privateKey = yield* fs.readFileString(config.ssh_host_private_key);
  const publicKey = yield* fs.readFileString(config.ssh_host_public_key);
  add("/etc/ssh/sshd_config.d/60-workvm.conf", SSH_CONFIG);
  return `#cloud-config\n${json({
    ...user,
    ssh_keys: { ed25519_private: privateKey, ed25519_public: publicKey },
    users: [
      {
        name: "workvm",
        shell: "/bin/bash",
        ssh_authorized_keys: [config.ssh_public_key],
        sudo: "ALL=(ALL) NOPASSWD:ALL",
      },
    ],
  })}`;
});

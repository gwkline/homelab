import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect, FileSystem, Schema } from "effect";
import type { Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DESKTOP_POD, GIB, readConfig } from "../config.ts";
import type { Config } from "../config.ts";
import { checkStoragePaths } from "../desktop-storage.ts";
// @effect-diagnostics asyncFunction:off
import { hostError } from "../error.ts";
import { hostLayer } from "../host.ts";
import { checked, grantTraversal } from "../install.ts";
import { appArmorProfile, guest, json, network, vmUnit } from "../render.ts";
import {
  approvedPod,
  available,
  guard,
  mount,
  refreshRules,
  reset,
  watch,
} from "../runtime.ts";

let directory: string;
const { join } = nodePath;
const fixtureMount = () => Effect.succeed("/fake");
const run = <A, E>(
  program: Effect.Effect<A, E, Layer.Success<typeof hostLayer>>
) => Effect.runPromise(Effect.provide(program, hostLayer));

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "work-docker-vm-"));
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const fixture = (): Config => ({
  address: "192.168.1.2",
  cpus: 4,
  disk_gib: 32,
  docker_key_sha256: "1".repeat(64),
  docker_version: "5:29.10.0-1~ubuntu.24.04~noble",
  host_reserve_gib: 35,
  instance_id: "fixture",
  local_ips: ["127.0.0.1", "192.168.1.2"],
  memory_mib: 8192,
  mount: directory,
  node: "gkline-desktop",
  pod_cidr: "10.42.1.0/24",
  pod_name: DESKTOP_POD,
  ports: { "18080": 40_000 },
  server_ca: join(directory, "authority/server/ca.pem"),
  server_cert: join(directory, "authority/server/cert.pem"),
  server_key: join(directory, "authority/server/key.pem"),
  sources: [
    {
      guest: "/data/repos/example",
      host: join(directory, "work-t3code/data/repos/example"),
    },
  ],
  start_gib: 35,
  stop_gib: 25,
  uuid: "00000000-0000-0000-0000-000000000001",
  watch_api: "https://localhost:6443",
  watch_ca: join(directory, "watch/ca.pem"),
  watch_token: join(directory, "watch/token"),
});

const publicKey = `ssh-ed25519 ${Buffer.concat([
  Buffer.from([0, 0, 0, 11]),
  Buffer.from("ssh-ed25519"),
  Buffer.from([0, 0, 0, 32]),
  Buffer.alloc(32, "x"),
]).toString("base64")}`;

const desktop = (): Config & {
  ssh_host_private_key: string;
  ssh_host_public_key: string;
} => ({
  ...fixture(),
  disk_gib: 64,
  ssh_host_private_key: join(directory, "authority/server/hostkey"),
  ssh_host_public_key: join(directory, "authority/server/hostkey.pub"),
  ssh_port: 2222,
  ssh_public_key: publicKey,
});

const pod = (config: Config, ip: string) => ({
  metadata: {
    labels: { app: "work-t3code-desktop" },
    name: config.pod_name,
  },
  spec: { automountServiceAccountToken: false, nodeName: config.node },
  status: {
    conditions: [{ status: "True", type: "Ready" }],
    phase: "Running",
    podIP: ip,
  },
});

describe("host runtime safety", () => {
  it("requires explicit desktop identity before installation or watching", async () => {
    const config = desktop();
    const path = join(directory, "config.json");
    await writeFile(path, json(config));
    await expect(run(readConfig(path))).resolves.toEqual({
      config,
      text: json(config),
    });
    await expect(run(watch(config))).rejects.toThrow(config.watch_ca);

    const retired = {
      ...pod(config, "10.42.1.7"),
      metadata: { labels: { app: "work-t3code" }, name: "work-t3code-0" },
    };
    for (const name of [undefined, "work-t3code-0"]) {
      const { pod_name: _podName, ...rest } = config;
      const invalid = name === undefined ? rest : { ...rest, pod_name: name };
      await writeFile(path, json(invalid));
      await expect(run(readConfig(path))).rejects.toThrow(
        "invalid private VM configuration"
      );
      const unchecked = invalid as Config;
      await expect(run(checked(unchecked))).rejects.toThrow(
        "invalid work pod identity"
      );
      await expect(run(watch(unchecked))).rejects.toThrow(
        "invalid work pod identity"
      );
      expect(approvedPod(unchecked, retired)).toBeUndefined();
      expect(approvedPod(unchecked, pod(config, "10.42.1.7"))).toBeUndefined();
    }
    expect(approvedPod(config, retired)).toBeUndefined();
  });

  it("restricts source exports to matching approved paths without symlink aliases", async () => {
    const config = fixture();
    const [source] = config.sources;
    if (!source) {
      throw new Error("missing fixture source");
    }
    await expect(run(checked(config))).resolves.toEqual(config);
    for (const path of [
      "/data",
      "/data/agent-state",
      "/home/node/.t3",
      "/home/node/.t3/userdata",
      "/secrets",
      "/data/repos/../secrets",
    ]) {
      await expect(
        run(checked({ ...config, sources: [{ ...source, guest: path }] }))
      ).rejects.toThrow();
    }
    await expect(
      run(
        checked({
          ...config,
          sources: [{ ...source, host: join(directory, "authority/private") }],
        })
      )
    ).rejects.toThrow("mapping mismatch");
    await mkdir(join(directory, "real/data/repos/example"), {
      recursive: true,
    });
    await symlink(join(directory, "real"), join(directory, "work-t3code"));
    await expect(run(checked(config))).rejects.toThrow(
      "symlinked source ancestry forbidden"
    );
  });

  it("bounds VM resource budgets and bridge mappings", async () => {
    const config = fixture();
    for (const override of [
      { memory_mib: 65_536 },
      { cpus: 16 },
      { disk_gib: 128 },
      { stop_gib: 1 },
      { start_gib: 1 },
    ]) {
      await expect(run(checked({ ...config, ...override }))).rejects.toThrow();
    }
    const invalidPorts: Config["ports"][] = [
      { "2376": 40_000 },
      { "3773": 40_000 },
      { "018080": 40_000 },
      { "18080": 22 },
    ];
    for (const ports of invalidPorts) {
      await expect(run(checked({ ...config, ports }))).rejects.toThrow();
    }
  });

  it("renders the expiring nft set, private denials and narrow reply paths", () => {
    const text = network(fixture(), 900, 901);
    for (const rule of [
      "timeout 15s",
      "meta skuid 900 jump vm_out",
      "meta skuid 901 jump proxy_out",
      "ip daddr @private4 reject",
      "ct direction reply ct state established",
      "ct mark 0x5744",
    ]) {
      expect(text).toContain(rule);
    }
    expect(text).not.toContain("flush ruleset");
    expect(text).not.toContain(
      "ct state established accept\n   ip daddr @private4"
    );
    expect(refreshRules("10.42.0.7")).toBe(
      "flush set inet work_docker work_pod\nadd element inet work_docker work_pod { 10.42.0.7 timeout 15s }\n"
    );
    expect(refreshRules()).toBe("flush set inet work_docker work_pod\n");
  });

  it.each([
    { guestSsh: false, ports: "2376, 2377" },
    { guestSsh: true, ports: "2376, 2377, 2222" },
  ])(
    "leaves host SSH to the host firewall (guest SSH: $guestSsh)",
    ({ guestSsh, ports }) => {
      const config = guestSsh ? desktop() : fixture();
      const address = guestSsh ? "10.42.1.1" : "10.42.0.1";
      const text = network({ ...config, address }, 900, 901);

      expect(text).toContain(`add table inet work_docker
delete table inet work_docker
table inet work_docker {
 set work_pod { type ipv4_addr; flags timeout; timeout 15s; }`);
      expect(text)
        .toContain(` chain input { type filter hook input priority -10; policy accept;
   ip daddr ${address} tcp dport { ${ports} } ip saddr @work_pod accept
   ip daddr ${address} tcp dport { ${ports} } drop
 }
 chain output { type filter hook output priority -10; policy accept;
   ip daddr 127.0.0.1 tcp dport @bridge_ports meta skuid != 901 reject
   meta skuid 901 jump proxy_out
   meta skuid 900 jump vm_out
 }`);
    }
  );

  it("rejects wildcard binds that would not match the ingress filter", async () => {
    await expect(
      run(checked({ ...fixture(), address: "0.0.0.0" }))
    ).rejects.toThrow("invalid filesystem UUID or IPv4 configuration");
  });

  it("keeps the VM sandbox, budgets and read-only source binds with the new entrypoint", () => {
    const config = fixture();
    const unit = vmUnit(config);
    for (const value of [
      "User=work-dockervm",
      "NoNewPrivileges=yes",
      "CapabilityBoundingSet=\n",
      "DevicePolicy=closed",
      "DeviceAllow=/dev/kvm rw",
      "PrivateDevices=no",
      "MemoryMax=10G",
      "MemorySwapMax=0",
      "CPUQuota=400%",
      "TasksMax=128",
      "Restart=no",
      "BindReadOnlyPaths=",
      "ConditionPathIsMountPoint=",
      "RequiresMountsFor=",
      "AppArmorProfile=work-dockervm",
      "ExecStart=/usr/bin/node /usr/local/lib/work-docker-vm/runtime.mjs start ",
      "ExecStop=/usr/bin/node /usr/local/lib/work-docker-vm/runtime.mjs powerdown ",
    ]) {
      expect(unit).toContain(value);
    }
    expect(unit).not.toContain("/var/run/docker.sock");
    expect(appArmorProfile(config)).toContain("/usr/bin/node ix,");
    expect(appArmorProfile(config)).not.toContain("/usr/bin/python3");
  });

  it("requires exact local ready tokenless Work pod identity", () => {
    const config = fixture();
    const ready = pod(config, "10.42.1.7");
    expect(approvedPod(config, ready)).toBe("10.42.1.7");
    for (const override of [
      { metadata: { ...ready.metadata, name: "other-pod" } },
      { spec: { ...ready.spec, hostNetwork: true } },
      { spec: { ...ready.spec, automountServiceAccountToken: true } },
      { status: { ...ready.status, podIP: "192.168.1.8" } },
      { status: { ...ready.status, conditions: [] } },
    ]) {
      expect(approvedPod(config, { ...ready, ...override })).toBeUndefined();
    }
  });

  it("keeps desktop identity and SSH exact and opt-in", async () => {
    const config = desktop();
    await expect(run(checked(config))).resolves.toEqual(config);
    const ready = pod(config, "10.42.1.7");
    expect(approvedPod(config, ready)).toBe("10.42.1.7");
    expect(
      approvedPod(config, {
        ...ready,
        spec: { ...ready.spec, nodeName: "agent-1" },
      })
    ).toBeUndefined();
    for (const invalid of [
      { ...config, ssh_port: 22 },
      { ...config, ssh_public_key: `${publicKey}\n${publicKey}` },
      { ...config, host_reserve_gib: 34 },
    ]) {
      await expect(run(checked(invalid))).rejects.toThrow();
    }
    const text = network(config, 900, 901);
    expect(text).toContain(
      "tcp dport { 2376, 2377, 2222 } ip saddr @work_pod accept"
    );
    expect(text).toContain(
      "ip daddr @work_pod tcp sport 2222 ct direction reply"
    );
    expect(network(fixture(), 900, 901)).not.toContain("2222");
  });

  it("seeds only the pinned desktop SSH key and guest host identity", async () => {
    const config = desktop();
    await mkdir(join(directory, "authority/server"), { recursive: true });
    for (const field of [
      "server_ca",
      "server_cert",
      "server_key",
      "ssh_host_private_key",
      "ssh_host_public_key",
    ] as const) {
      await writeFile(config[field], `fixture-${field}`);
    }
    const text = await run(guest(config));
    const seed = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Struct({
          disable_root: Schema.Boolean,
          ssh_keys: Schema.Struct({ ed25519_private: Schema.String }),
          ssh_pwauth: Schema.Boolean,
          users: Schema.Array(
            Schema.Struct({ ssh_authorized_keys: Schema.Array(Schema.String) })
          ),
          write_files: Schema.Array(
            Schema.Struct({ content: Schema.String, path: Schema.String })
          ),
        })
      )
    )(text.slice("#cloud-config\n".length));
    expect(seed.ssh_pwauth).toBe(false);
    expect(seed.disable_root).toBe(true);
    expect(seed.users[0]?.ssh_authorized_keys).toEqual([publicKey]);
    expect(seed.ssh_keys.ed25519_private).toBe("fixture-ssh_host_private_key");
    const entry = seed.write_files.find(
      (file) => file.path === "/etc/ssh/sshd_config.d/60-workvm.conf"
    );
    const ssh = Buffer.from(entry?.content ?? "", "base64").toString();
    for (const line of [
      "PasswordAuthentication no",
      "PermitRootLogin no",
      "AllowUsers workvm",
    ]) {
      expect(ssh).toContain(line);
    }
  });

  it("measures loop host reserve independently and fails when either measurement fails", async () => {
    const config = desktop();
    await expect(
      run(
        available(config, fixtureMount, (file) =>
          Effect.succeed((file === "/" ? 65 : 100) * GIB)
        )
      )
    ).resolves.toBe(30 * GIB);
    await expect(
      run(
        available(config, fixtureMount, (file) =>
          file === "/"
            ? Effect.fail(hostError("unavailable"))
            : Effect.succeed(100 * GIB)
        )
      )
    ).rejects.toThrow("unavailable");
  });

  it("stops the VM under pressure and reuses legacy inhibition until real headroom is restored", async () => {
    const inhibit = join(directory, "state", "inhibited");
    const config = fixture();
    let stopped = 0;
    expect(
      await run(
        guard(
          config,
          0,
          inhibit,
          Effect.sync(() => {
            stopped += 1;
          })
        )
      )
    ).toBe(true);
    expect(stopped).toBe(1);
    const marker = FileSystem.FileSystem.use((fs) => fs.exists(inhibit));
    expect(await run(marker)).toBe(true);
    await expect(
      run(reset(config, inhibit, () => Effect.succeed(34 * GIB)))
    ).rejects.toThrow("cannot clear inhibition");
    expect(await run(marker)).toBe(true);
    await run(reset(config, inhibit, () => Effect.succeed(36 * GIB)));
    expect(await run(marker)).toBe(false);
  });

  it("grants traversal only to denying ancestors, not the mount", async () => {
    const parent = join(directory, "a");
    const source = join(parent, "b", "repo");
    await mkdir(source, { recursive: true });
    await chmod(parent, 0o700);
    await chmod(directory, 0o700);
    const calls: string[] = [];
    const granted = await run(
      grantTraversal(
        {
          mount: directory,
          sources: [{ guest: "/data/repos/example", host: source }],
        },
        999,
        (path) =>
          Effect.sync(() => {
            calls.push(path);
          })
      )
    );
    expect(granted).toEqual([parent]);
    expect(calls).toEqual([parent]);
  });

  it("fails closed when the mount UUID is missing", async () => {
    await expect(run(mount(fixture()))).rejects.toThrow(
      "required filesystem UUID identity unavailable"
    );
  });

  it("refuses each legacy desktop storage path and dangling symlinks", async () => {
    const base = join(directory, "base");
    const files = {
      base,
      image: join(base, "work-data.img"),
      target: join(directory, "mountpoint"),
      unit: join(directory, "fixture.mount"),
    };
    await expect(run(checkStoragePaths(files))).rejects.toThrow(
      "Unexpected base directory"
    );
    await mkdir(base);
    await expect(run(checkStoragePaths(files))).resolves.toBeUndefined();
    for (const path of [files.image, files.target, files.unit]) {
      await symlink(join(directory, "missing"), path);
      await expect(run(checkStoragePaths(files))).rejects.toThrow(
        "already exists"
      );
      await rm(path);
    }
  });
});

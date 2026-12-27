import { lstat, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { get } from "node:https";
import { isIPv4 } from "node:net";
import nodePath from "node:path";

import {
  Effect,
  FileSystem,
  Option,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect";

import { DESKTOP_POD, GIB } from "./config.ts";
import type { Config } from "./config.ts";
import type { HostError } from "./error.ts";
import { hostError } from "./error.ts";
import { freeBytes, output, run, syscall } from "./host.ts";

export const UNIT = "work-dockervm.service";
export const INHIBIT = "/var/lib/work-docker-vm/inhibited";
export const QMP = "/run/work-dockervm/qmp.sock";
const { dirname, join } = nodePath;

type MountConfig = Pick<Config, "mount" | "uuid">;
type BudgetConfig = MountConfig & Pick<Config, "host_reserve_gib">;

export const mount = Effect.fnUntraced(function* mount(config: MountConfig) {
  const path = config.mount;
  const device = yield* syscall(() =>
    stat(join("/dev/disk/by-uuid", config.uuid), { bigint: true })
  ).pipe(
    Effect.mapError(() =>
      hostError("required filesystem UUID identity unavailable")
    )
  );
  const mounted = yield* syscall(() => lstat(path, { bigint: true }));
  const [parent, root] = yield* syscall(() =>
    Promise.all([
      stat(dirname(path), { bigint: true }),
      stat("/", { bigint: true }),
    ])
  );
  if (
    !mounted.isDirectory() ||
    !device.isBlockDevice() ||
    mounted.dev !== device.rdev ||
    mounted.dev === root.dev ||
    mounted.dev === parent.dev
  ) {
    return yield* Effect.fail(
      hostError("required separate filesystem unavailable")
    );
  }
  return path;
});

export const available = Effect.fnUntraced(function* available(
  config: BudgetConfig,
  verifyMount: typeof mount = mount,
  measure: typeof freeBytes = freeBytes
) {
  const volume = yield* measure(yield* verifyMount(config));
  if (config.host_reserve_gib === undefined) {
    return volume;
  }
  const host = yield* measure("/");
  return Math.min(volume, Math.max(0, host - config.host_reserve_gib * GIB));
});

const QEMU = "/usr/bin/qemu-system-x86_64";

export const start = Effect.fnUntraced(function* start(config: Config) {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* mount(config);
  if (
    (yield* fs.exists(INHIBIT)) ||
    (yield* available(config)) < config.start_gib * GIB
  ) {
    return yield* Effect.fail(
      hostError(
        "VM start inhibited or insufficient separate-filesystem headroom"
      )
    );
  }
  const vm = join(base, "vm");
  const args = [
    QEMU,
    "-machine",
    "q35,accel=kvm,dump-guest-core=off,mem-merge=off",
    "-cpu",
    "host",
    "-smp",
    String(config.cpus),
    "-m",
    String(config.memory_mib),
    "-nodefaults",
    "-no-user-config",
    "-display",
    "none",
    "-monitor",
    "none",
    "-sandbox",
    "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
    "-qmp",
    `unix:${QMP},server=on,wait=off`,
    "-serial",
    `file:${join(vm, "serial.log")}`,
    "-drive",
    `file=${join(vm, "disk.qcow2")},if=virtio,format=qcow2,cache=none`,
    "-drive",
    `file=${join(vm, "seed.iso")},if=virtio,format=raw,readonly=on`,
  ];
  const forwards = [`tcp:${config.address}:2376-10.0.2.15:2376`];
  if (config.ssh_port) {
    forwards.push(`tcp:${config.address}:${config.ssh_port}-10.0.2.15:22`);
  }
  for (const [port, bridge] of Object.entries(config.ports)) {
    forwards.push(`tcp:127.0.0.1:${bridge}-10.0.2.15:${port}`);
  }
  args.push(
    "-netdev",
    `user,id=net0,ipv6=off,${forwards.map((item) => `hostfwd=${item}`).join(",")}`,
    "-device",
    "virtio-net-pci,netdev=net0,mac=52:54:00:77:00:01"
  );
  const baseInfo = yield* syscall(() => stat(base, { bigint: true }));
  for (const [index, source] of config.sources.entries()) {
    const path = join("/run/work-dockervm/exports", String(index));
    const original = yield* syscall(() => lstat(source.host, { bigint: true }));
    if (original.dev !== baseInfo.dev || original.isSymbolicLink()) {
      return yield* Effect.fail(
        hostError("source export is not on the verified filesystem")
      );
    }
    const options = yield* output("/usr/bin/findmnt", [
      "-n",
      "-T",
      path,
      "-o",
      "VFS-OPTIONS",
    ]);
    if (!options.split(",").includes("ro")) {
      return yield* Effect.fail(
        hostError("host source export is not enforced read-only")
      );
    }
    args.push(
      "-fsdev",
      `local,id=source${index},path=${path},security_model=none,readonly=on,multidevs=forbid`,
      "-device",
      `virtio-9p-pci,fsdev=source${index},mount_tag=source${index}`
    );
  }
  const { execve } = process;
  if (!execve) {
    return yield* Effect.fail(
      hostError("host Node.js does not support execve")
    );
  }
  return yield* Effect.try({
    catch: (cause) => hostError("cannot exec QEMU", cause),
    try: () => execve(QEMU, args, process.env),
  });
});

export const refreshRules = (address?: string) =>
  `flush set inet work_docker work_pod\n${
    address && isIPv4(address)
      ? `add element inet work_docker work_pod { ${address} timeout 15s }\n`
      : ""
  }`;

const refresh = (address: string | undefined) =>
  run("nft", ["-f", "-"], {
    stdin: Stream.make(Buffer.from(refreshRules(address))),
    stdout: "ignore",
  });

export const ipv4Number = (value: string) =>
  isIPv4(value)
    ? value
        .split(".")
        .reduce((number, octet) => number * 256 + Number(octet), 0)
    : undefined;

export const ipv4Network = (cidr: string) => {
  const [text, prefixText = "32", extra] = cidr.split("/");
  const address = text === undefined ? undefined : ipv4Number(text);
  const prefix = /^\d+$/u.test(prefixText) ? Number(prefixText) : -1;
  const size = 2 ** (32 - prefix);
  if (
    address === undefined ||
    extra !== undefined ||
    prefix < 0 ||
    prefix > 32 ||
    address % size !== 0
  ) {
    return;
  }
  return { address, size };
};

const Pod = Schema.Struct({
  metadata: Schema.Struct({
    labels: Schema.Struct({ app: Schema.String }),
    name: Schema.String,
  }),
  spec: Schema.Struct({
    automountServiceAccountToken: Schema.Literal(false),
    hostNetwork: Schema.optionalKey(Schema.Literal(false)),
    nodeName: Schema.String,
  }),
  status: Schema.Struct({
    conditions: Schema.Array(
      Schema.Struct({ status: Schema.String, type: Schema.String })
    ),
    phase: Schema.Literal("Running"),
    podIP: Schema.String,
  }),
});

const approve = (
  config: Pick<Config, "node" | "pod_cidr" | "pod_name">,
  pod: typeof Pod.Type
) => {
  const { metadata, spec, status } = pod;
  const ip = ipv4Number(status.podIP);
  const network = ipv4Network(config.pod_cidr);
  const allowed =
    config.pod_name === DESKTOP_POD &&
    metadata.name === DESKTOP_POD &&
    metadata.labels.app === "work-t3code-desktop" &&
    spec.nodeName === config.node &&
    status.conditions.some(
      (condition) => condition.type === "Ready" && condition.status === "True"
    ) &&
    network &&
    ip !== undefined &&
    ip >= network.address &&
    ip < network.address + network.size;
  return allowed ? status.podIP : undefined;
};

const decodePod = Schema.decodeUnknownResult(Pod);
export const approvedPod = (
  config: Pick<Config, "node" | "pod_cidr" | "pod_name">,
  input: unknown
) => {
  const pod = decodePod(input);
  return Result.isSuccess(pod) ? approve(config, pod.success) : undefined;
};

const readPod = (url: string, ca: Uint8Array, token: string) =>
  Effect.callback<string, HostError>((resume, signal) => {
    const fail = () =>
      resume(Effect.fail(hostError("work pod API unavailable")));
    const onResponse = (response: IncomingMessage) => {
      response.on("error", fail);
      if (response.statusCode !== 200) {
        response.destroy();
        fail();
        return;
      }
      let body = "";
      response.setEncoding("utf-8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => resume(Effect.succeed(body)));
    };
    try {
      const request = get(
        url,
        {
          ca: Buffer.from(ca),
          headers: { Authorization: `Bearer ${token}` },
          signal,
        },
        onResponse
      );
      request.on("error", fail);
    } catch {
      fail();
    }
  }).pipe(Effect.timeout("4 seconds"));

export const watch = Effect.fnUntraced(function* watch(config: Config) {
  if (config.pod_name !== DESKTOP_POD) {
    return yield* Effect.fail(hostError("invalid work pod identity"));
  }
  const fs = yield* FileSystem.FileSystem;
  const ca = yield* fs.readFile(config.watch_ca);
  const decode = Schema.decodeEffect(Schema.fromJsonString(Pod));
  const lookup = Effect.gen(function* lookup() {
    const token = yield* fs.readFileString(config.watch_token);
    const body = yield* readPod(
      `${config.watch_api}/api/v1/namespaces/work/pods/${DESKTOP_POD}`,
      ca,
      token.trim()
    );
    return approve(config, yield* decode(body));
  });
  yield* lookup.pipe(
    Effect.option,
    Effect.flatMap((address) =>
      refresh(Option.getOrUndefined(address)).pipe(Effect.ignore)
    ),
    Effect.repeat(Schedule.spaced("3 seconds"))
  );
});

export const guard = Effect.fnUntraced(function* guard(
  config: BudgetConfig & Pick<Config, "stop_gib">,
  fixture?: number,
  inhibit = INHIBIT,
  stopUnit: ReturnType<typeof run> = run("systemctl", ["stop", UNIT])
) {
  const fs = yield* FileSystem.FileSystem;
  const value =
    fixture ?? (yield* available(config).pipe(Effect.orElseSucceed(() => 0)));
  if (value >= config.stop_gib * GIB) {
    return false;
  }
  yield* fs.makeDirectory(dirname(inhibit), { recursive: true });
  yield* fs.writeFileString(
    inhibit,
    "separate filesystem unavailable or pressure stop\n"
  );
  yield* stopUnit;
  return true;
});

export const reset = Effect.fnUntraced(function* reset(
  config: BudgetConfig & Pick<Config, "start_gib">,
  inhibit = INHIBIT,
  measure: typeof available = available
) {
  if ((yield* measure(config)) < config.start_gib * GIB) {
    return yield* Effect.fail(
      hostError("cannot clear inhibition below the real launch budget")
    );
  }
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(inhibit, { force: true });
});

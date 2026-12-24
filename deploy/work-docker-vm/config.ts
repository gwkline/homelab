import { Effect, FileSystem, Schema } from "effect";

import { hostError } from "./error.ts";

export const WORK_POD = "work-t3code-0";
export const DESKTOP_POD = "work-t3code-desktop-0";
export const RESERVED_PORTS = [2376, 2377, 3773, 6443];
export const GIB = 2 ** 30;

const PrivateConfig = Schema.Struct({
  address: Schema.String,
  cpus: Schema.Int,
  disk_gib: Schema.Int,
  docker_key_sha256: Schema.String,
  docker_version: Schema.String,
  host_reserve_gib: Schema.optionalKey(Schema.Int),
  instance_id: Schema.String,
  local_ips: Schema.Array(Schema.String),
  memory_mib: Schema.Int,
  mount: Schema.String,
  node: Schema.String,
  pod_cidr: Schema.String,
  pod_name: Schema.optionalKey(Schema.Literals([WORK_POD, DESKTOP_POD])),
  ports: Schema.Record(Schema.String, Schema.Int),
  server_ca: Schema.String,
  server_cert: Schema.String,
  server_key: Schema.String,
  sources: Schema.Array(
    Schema.Struct({ guest: Schema.String, host: Schema.String })
  ),
  ssh_host_private_key: Schema.optionalKey(Schema.String),
  ssh_host_public_key: Schema.optionalKey(Schema.String),
  ssh_port: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  ssh_public_key: Schema.optionalKey(Schema.String),
  start_gib: Schema.Int,
  stop_gib: Schema.Int,
  uuid: Schema.String,
  watch_api: Schema.String,
  watch_ca: Schema.String,
  watch_token: Schema.String,
});
export type Config = typeof PrivateConfig.Type;

export const readConfig = Effect.fnUntraced(function* readConfig(file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);
  const config = yield* Schema.decodeEffect(
    Schema.fromJsonString(PrivateConfig)
  )(text).pipe(
    Effect.mapError(() => hostError("invalid private VM configuration"))
  );
  return { config, text };
});

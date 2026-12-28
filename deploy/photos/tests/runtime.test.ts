import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { assert } from "vitest";

// Records every docker call; FAIL_ON makes the matching one fail.
const FAKE_DOCKER = `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "$*" in *"$FAIL_ON"*) exit 1 ;; esac
if [ -n "$PULL_FAILURE" ]; then
  case "$*" in
    "image inspect ghcr.io/immich-app/immich-server:"*) exit 1 ;;
    "pull -q ghcr.io/immich-app/immich-server:"*)
      case "$PULL_FAILURE" in
        permanent)
          echo "error from registry: manifest unknown" >&2
          exit 1 ;;
        transient-once)
          if [ -f "$DOCKER_LOG.retried" ]; then exit 0; fi
          touch "$DOCKER_LOG.retried" ;;
      esac
      echo "error from registry: retry-after: 414.967µs, allowed: 44000/minute" >&2
      exit 1 ;;
  esac
fi
case "$1" in
  create) echo "created id$$" >> "$DOCKER_LOG"; echo "id$$" ;;
  inspect) echo true ;;
  exec)
    case "$*" in
      *pg_dump*) if [ "$FAIL_ON" != empty-dump ]; then echo dump; fi ;;
      *pg_restore*) test "$(cat)" = dump ;;
      *-i*) cat >/dev/null ;;
    esac ;;
  cp) case "$2" in *:/tmp/expected.json) echo '{}' > "$3" ;; esac ;;
  run) case "$*" in *-cf*) echo tar ;; *-xf*) cat >/dev/null ;; esac ;;
esac
`;

const verify = (failOn: string, pullFailure = "") =>
  Effect.gen(function* runRuntime() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped();
    const log = `${root}/docker.log`;
    yield* fs.writeFileString(`${root}/docker`, FAKE_DOCKER, { mode: 0o755 });
    const handle = yield* spawner.spawn(
      ChildProcess.make(
        process.execPath,
        [path.join(import.meta.dirname, "runtime.ts")],
        {
          env: {
            DOCKER_LOG: log,
            FAIL_ON: failOn,
            PATH: `${root}:${process.env.PATH}`,
            PHOTOS_PREFETCH_DIR: root,
            PHOTOS_PULL_RETRY_BASE_MS: "10",
            PULL_FAILURE: pullFailure,
          },
          extendEnv: true,
        }
      )
    );
    const [output, code] = yield* Effect.all(
      [handle.all.pipe(Stream.decodeText, Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" }
    );
    const calls = (yield* fs.readFileString(log)).trim().split("\n");
    return { calls, code, output };
  });

const count = (calls: readonly string[], pattern: RegExp) =>
  calls.filter((call) => pattern.test(call)).length;

const assertCleanedUp = (calls: readonly string[]) => {
  const ids = (prefix: string) =>
    calls
      .filter((call) => call.startsWith(prefix))
      .map((call) => call.slice(prefix.length))
      .toSorted();
  assert.deepStrictEqual(ids("rm -fv "), ids("created "));
  assert.match(calls.at(-1) ?? "", /^network rm /u);
};

const immichPull = /^pull -q ghcr\.io\/immich-app\/immich-server:/u;
const sharingCall = /^exec .* \/tmp\/sharing\.mjs /u;

it.live(
  "retries a transient image pull failure and runs the smoke test",
  () =>
    Effect.gen(function* retriesPull() {
      const { calls, code, output } = yield* verify(
        "never-matches",
        "transient-once"
      );
      assert.strictEqual(code, 0, output);
      assert.strictEqual(count(calls, immichPull), 2);
      assert.match(output, /Fresh Photos stack verified/u);
      assertCleanedUp(calls);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000
);

for (const [failure, attempts, diagnostic] of [
  ["transient", 4, /retry-after: 414\.967µs, allowed: 44000\/minute/u],
  ["permanent", 1, /manifest unknown/u],
] as const) {
  it.live(
    `cleans up after a ${failure} image pull failure (${attempts} attempts)`,
    () =>
      Effect.gen(function* pullFails() {
        const { calls, code, output } = yield* verify("never-matches", failure);
        assert.strictEqual(code, 1, output);
        assert.strictEqual(count(calls, immichPull), attempts);
        assert.match(
          output,
          /docker pull ghcr\.io\/immich-app\/immich-server:\S+ exited with code 1:/u
        );
        assert.match(output, diagnostic);
        assertCleanedUp(calls);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000
  );
}

it.live(
  "backs up, restores into a fresh stack and removes everything",
  () =>
    Effect.gen(function* passes() {
      const { calls, code, output } = yield* verify("never-matches");
      assert.strictEqual(code, 0, output);
      assert.match(output, /Fresh Photos stack verified/u);
      assert.match(
        output,
        /Photos runtime timings: .*restored sharing=\d+\.\d+s/u
      );
      assert.deepStrictEqual(
        calls
          .filter((call) => sharingCall.test(call))
          .map((call) => call.split(" ").at(-1)),
        ["control", "restricted", "restored"]
      );
      assert.strictEqual(
        count(calls, /^cp .*\/sharing\.mjs \S+:\/tmp\/sharing\.mjs$/u),
        2
      );
      assert.strictEqual(count(calls, /node_modules\/effect/u), 0);
      assert.strictEqual(
        count(calls, /^cp .*\/tests\/geodata\/\. \S+:\/build\/geodata\/$/u),
        2
      );
      assert.strictEqual(
        count(calls, /^exec \S+ sh -c curl .*\/api\/server\/ping$/u),
        3
      );
      assert.match(
        calls.find((call) => call.includes("pg_restore")) ?? "",
        /^exec -i \S+ sh -c umask 077; cat > \/tmp\/db\.dump && pg_restore -U postgres --jobs=2 --exit-on-error -d immich \/tmp\/db\.dump$/u
      );
      assert.strictEqual(
        count(
          calls,
          /^create .* ghcr\.io\/immich-app\/postgres:\S+ postgres -c config_file=\/etc\/postgresql\/postgresql\.conf -c fsync=off -c synchronous_commit=off -c full_page_writes=off$/u
        ),
        2
      );
      assert.strictEqual(
        count(calls, /^exec \S+ pg_dump -U postgres -Fc -Z 0 immich$/u),
        1
      );
      assert.strictEqual(count(calls, /^create /u), 6);
      assert.strictEqual(count(calls, /^rm -fv /u), 6);
      assert.match(calls.at(-1) ?? "", /^network rm photos-[0-9a-f]{16}$/u);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000
);

it.live(
  "removes containers and the network after a failure",
  () =>
    Effect.gen(function* fails() {
      const { calls, code, output } = yield* verify("disable-links");
      assert.strictEqual(code, 1, output);
      assert.strictEqual(count(calls, /^rm -fv /u), 3);
      assert.match(calls.at(-1) ?? "", /^network rm /u);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000
);

it.live(
  "does not start sharing checks if the geodata fixture cannot be staged",
  () =>
    Effect.gen(function* geodataCopyFails() {
      const { calls, code, output } = yield* verify("/build/geodata/");
      assert.strictEqual(code, 1, output);
      assert.match(output, /docker cp exited with code 1/u);
      assert.strictEqual(count(calls, sharingCall), 0);
      assertCleanedUp(calls);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000
);

for (const [name, failOn] of [
  ["the restore command fails", "--jobs=2"],
  ["the database archive is empty", "empty-dump"],
] as const) {
  it.live(
    `aborts recovery and cleans up when ${name}`,
    () =>
      Effect.gen(function* restoreFails() {
        const { calls, code, output } = yield* verify(failOn);
        assert.strictEqual(code, 1, output);
        assert.match(output, /docker exec exited with code 1/u);
        assert.strictEqual(
          count(calls, /^exec .* \/tmp\/sharing\.mjs restored$/u),
          0
        );
        assertCleanedUp(calls);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000
  );
}

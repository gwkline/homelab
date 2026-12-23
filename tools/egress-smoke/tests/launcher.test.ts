import { it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Console, Effect, Schema } from "effect";
import { assert } from "vitest";

import { launchSmoke } from "../src/launcher.ts";

const probe = 'console.log("probe fixture")';
const name = "egress-smoke";
const cleanupArgs = ["sandbox", "work"].map((namespace) => [
  "delete",
  "configmap",
  name,
  "-n",
  namespace,
  "--ignore-not-found",
]);

const result = (stdout = "", exitCode = 0, stderr = ""): CommandResult => ({
  command: "kubectl",
  exitCode,
  stderr,
  stdout,
});

const fixture = (...results: CommandResult[]) => {
  const script = makeProcessScript();
  script.results.push(...results);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const testConsole: Console.Console = {
    ...console,
    error: (line: string) => {
      stderr.push(line);
    },
    log: (line: string) => {
      stdout.push(line);
    },
  };
  const run = (env: Readonly<Record<string, string>> = {}) =>
    launchSmoke(env, probe).pipe(
      Effect.provide(makeProcessFake(script)),
      Effect.provideService(Console.Console, testConsole)
    );
  return { run, script, stderr, stdout };
};

const startJobs = Array.from({ length: 6 }, () => result());

it.effect(
  "mounts the same bundle in both Jobs and cleans up after success",
  () =>
    Effect.gen(function* success() {
      const { run, script, stderr, stdout } = fixture(
        result("192.168.1.8\n"),
        ...startJobs,
        result("SuccessCriteriaMet "),
        result("Complete "),
        result("sandbox probe passed\n"),
        result("work probe passed\n"),
        result(),
        result()
      );
      assert.equal(yield* run(), 0);
      assert.deepEqual(script.calls[0]?.args, [
        "get",
        "nodes",
        "-o",
        'jsonpath={.items[0].status.addresses[?(@.type=="InternalIP")].address}',
      ]);
      assert.equal(script.results.length, 0);
      for (const [index, namespace] of ["sandbox", "work"].entries()) {
        const [deleteJob, publish, applyJob] = script.calls.slice(
          1 + index * 3,
          4 + index * 3
        );
        assert.deepEqual(deleteJob?.args, [
          "delete",
          "job",
          name,
          "-n",
          namespace,
          "--ignore-not-found",
          "--cascade=foreground",
          "--wait=true",
        ]);
        assert.deepEqual(publish?.args, [
          "apply",
          "--server-side",
          "--field-manager=egress-smoke",
          "-f",
          "-",
        ]);
        assert.deepEqual(
          yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
            publish?.stdin ?? ""
          ),
          {
            apiVersion: "v1",
            data: { "egress-smoke.mjs": probe },
            kind: "ConfigMap",
            metadata: { name, namespace },
          }
        );
        assert.deepEqual(applyJob?.args, ["apply", "-f", "-"]);
        assert.include(applyJob?.stdin, `"namespace":"${namespace}"`);
        assert.include(applyJob?.stdin, '"automountServiceAccountToken":false');
        assert.include(
          applyJob?.stdin,
          '"name":"EGRESS_SMOKE_LAN_TARGET","value":"192.168.1.8"'
        );
        assert.include(
          applyJob?.stdin,
          '"name":"EGRESS_SMOKE_LAN_PORT","value":"6443"'
        );
        assert.include(applyJob?.stdin, "test -d /data/repos/homelab/.git");
        assert.include(applyJob?.stdin, "node /smoke/egress-smoke.mjs");
        assert.include(applyJob?.stdin, '"configMap":{"name":"egress-smoke"}');
      }
      assert.deepEqual(
        script.calls.slice(-2).map(({ args }) => args),
        cleanupArgs
      );
      assert.isTrue(
        script.calls.every(
          ({ args, env }) => !args.includes("--context") && env === undefined
        )
      );
      assert.includeMembers(stdout, [
        "sandbox probe passed",
        "work probe passed",
        "PASS: egress policy holds in: sandbox work",
      ]);
      assert.deepEqual(stderr, []);
    })
);

it.effect.each([
  ["failed probe", "FailureTarget ", []],
  ["pod startup failure", "", [result("ImagePullBackOff")]],
] as const)(
  "diagnoses a %s, prints both logs and cleans up",
  ([_label, condition, podStatus]) =>
    Effect.gen(function* failure() {
      const diagnostics = Array.from(
        { length: 25 },
        (_, index) => `line ${index + 1}`
      );
      const { run, script, stderr, stdout } = fixture(
        ...startJobs,
        result(condition),
        ...podStatus,
        result("Complete "),
        result("sandbox report"),
        result("work report"),
        result(`${diagnostics.join("\n")}\n`),
        result("", 1, "cleanup denied"),
        result()
      );
      assert.equal(
        yield* run({
          EGRESS_SMOKE_LAN_PORT: "80",
          EGRESS_SMOKE_LAN_TARGET: "192.168.1.1",
        }),
        1
      );
      assert.deepEqual(script.calls[0]?.args.slice(0, 2), ["delete", "job"]);
      assert.include(
        script.calls[2]?.stdin,
        '"name":"EGRESS_SMOKE_LAN_PORT","value":"80"'
      );
      assert.deepEqual(script.calls.at(-3)?.args, [
        "describe",
        "job",
        name,
        "-n",
        "sandbox",
      ]);
      assert.deepEqual(
        script.calls.slice(-2).map(({ args }) => args),
        cleanupArgs
      );
      assert.deepEqual(stderr, [
        "==> sandbox: FAILED",
        diagnostics.slice(-20).join("\n"),
      ]);
      assert.deepEqual(stdout.slice(-4), [
        "----- sandbox -----",
        "sandbox report",
        "----- work -----",
        "work report",
      ]);
      assert.equal(script.results.length, 0);
    })
);

it.effect(
  "refuses to create anything when no node InternalIP is available",
  () =>
    Effect.gen(function* noInternalIp() {
      const { run, script, stderr } = fixture(result());
      assert.equal(yield* run({ EGRESS_SMOKE_LAN_TARGET: "" }), 1);
      assert.lengthOf(script.calls, 1);
      assert.deepEqual(stderr, [
        "FAIL: no node InternalIP; set EGRESS_SMOKE_LAN_TARGET",
      ]);
    })
);

it.effect(
  "keeps a setup command's exit code and still cleans both namespaces",
  () =>
    Effect.gen(function* setupFailure() {
      const { run, script, stderr } = fixture(
        result(),
        result("", 7, "configmap apply rejected\n"),
        result(),
        result()
      );
      assert.equal(yield* run({ EGRESS_SMOKE_LAN_TARGET: "192.168.1.1" }), 7);
      assert.deepEqual(
        script.calls.slice(-2).map(({ args }) => args),
        cleanupArgs
      );
      assert.deepEqual(stderr, ["configmap apply rejected"]);
      assert.equal(script.results.length, 0);
    })
);

import { Console, Effect } from "effect";

import { Kubectl } from "./command.ts";
import { SmokeError } from "./smoke-error.ts";

const impersonation = "--as=system:serviceaccount:agents:console";

export const checkCanI = Effect.fnUntraced(function* (
  env: Record<string, string>,
  expected: "yes" | "no",
  verb: string,
  resource: string,
  options: readonly string[],
  subresource?: string
) {
  const kubectl = yield* Kubectl;
  const { exitCode, stderr, stdout } = yield* kubectl.run(
    [
      "auth",
      "can-i",
      verb,
      resource,
      ...options,
      ...(subresource === undefined ? [] : [`--subresource=${subresource}`]),
      impersonation,
    ],
    env
  );
  if (stderr !== "") {
    yield* Console.error(stderr.replace(/\n+$/u, ""));
  }
  const answer = stdout.replace(/\n+$/u, "");
  if (answer !== expected || exitCode !== (expected === "yes" ? 0 : 1)) {
    const target =
      subresource === undefined ? resource : `${resource}/${subresource}`;
    return yield* new SmokeError({
      message: `FAIL: Console RBAC can-i ${verb} ${target}: expected ${expected}, got ${answer || "<empty>"} (kubectl status ${exitCode})`,
    });
  }
});

export const checkConsoleRbac = Effect.fnUntraced(function* (
  env: Record<string, string>
) {
  const all = ["--all-namespaces"];
  for (const resource of [
    "nodes",
    "pods",
    "services",
    "ingresses.networking.k8s.io",
    "namespaces",
    "events",
    "deployments.apps",
    "replicasets.apps",
  ]) {
    const options = resource === "namespaces" ? [] : all;
    yield* checkCanI(env, "yes", "list", resource, options);
    yield* checkCanI(env, "yes", "watch", resource, options);
  }
  for (const resource of [
    "nodes",
    "pods",
    "services",
    "ingresses.networking.k8s.io",
  ]) {
    yield* checkCanI(env, "no", "get", resource, all);
  }
  for (const resource of [
    "namespaces",
    "events",
    "deployments.apps",
    "replicasets.apps",
  ]) {
    yield* checkCanI(env, "no", "get", resource, []);
  }
  for (const resource of [
    "secrets",
    "configmaps",
    "events.events.k8s.io",
    "roles.rbac.authorization.k8s.io",
  ]) {
    yield* checkCanI(env, "no", "list", resource, all);
  }
  yield* checkCanI(env, "yes", "get", "pods", ["-n", "agents"], "log");
  yield* checkCanI(env, "yes", "get", "pods", ["-n", "sandbox"], "log");
  yield* checkCanI(env, "no", "get", "pods", ["-n", "photos"], "log");
  yield* checkCanI(env, "no", "get", "pods", all, "log");
  yield* checkCanI(env, "no", "create", "pods", ["-n", "sandbox"], "exec");
  yield* checkCanI(env, "no", "get", "nodes", [], "proxy");
  yield* checkCanI(env, "no", "create", "deployments.apps", all);
  yield* checkCanI(env, "no", "patch", "services", all);
  yield* checkCanI(env, "no", "create", "jobs", ["-n", "sandbox"]);
});

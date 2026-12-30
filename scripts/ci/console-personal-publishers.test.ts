import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { beforeAll, expect, it } from "vitest";
import YAML from "yaml";

import {
  personalBackups,
  personalWorkloads,
} from "../../apps/console/server/src/personal-scope.ts";
import { personalManifests } from "../../deploy/console/personal-manifests.ts";

interface Rule {
  readonly resourceNames?: readonly string[];
  readonly resources: readonly string[];
  readonly verbs: readonly string[];
}
interface Resource {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly rules?: readonly Rule[];
  readonly spec?: {
    readonly suspend?: boolean;
    readonly egress?: readonly unknown[];
    readonly podSelector?: {
      readonly matchExpressions?: readonly {
        readonly key: string;
        readonly values: readonly string[];
      }[];
    };
    readonly jobTemplate?: unknown;
  };
}

const parse = (yaml: string): Resource[] =>
  YAML.parseAllDocuments(yaml).map((document) => document.toJS());
const render = (path: string) =>
  parse(execFileSync("kubectl", ["kustomize", path], { encoding: "utf-8" }));

let trial: readonly Resource[];
let home: readonly Resource[];
const nas = () =>
  parse(readFileSync("deploy/console/trial/personal/nas-rbac.yaml", "utf-8"));

beforeAll(() => {
  trial = render("deploy/console/trial/personal");
  home = render("clusters/home");
}, 60_000);

it("keeps the checked-in YAML equal to its source", () => {
  for (const [file, documents] of Object.entries(personalManifests)) {
    expect(
      parse(readFileSync(`deploy/console/trial/personal/${file}`, "utf-8"))
    ).toEqual(documents);
  }
});

it("grants only named reads and its own ConfigMap patch", () => {
  const resources = [...trial, ...nas()];
  expect(resources.filter(({ kind }) => kind.startsWith("Cluster"))).toEqual(
    []
  );
  const roles = resources.filter(({ kind }) => kind === "Role");
  expect(new Set(roles.map(({ metadata }) => metadata.namespace))).toEqual(
    new Set(["agents", "database", "backup"])
  );
  const grants = roles.flatMap(({ metadata, rules = [] }) =>
    rules.flatMap(({ resourceNames = [], resources: kinds, verbs }) => {
      expect(resourceNames.length).toBeGreaterThan(0);
      return resourceNames.map(
        (name) =>
          `${metadata.name} ${verbs.join(",")} ${metadata.namespace}/${kinds.join(",")}/${name}`
      );
    })
  );
  const workloads = personalWorkloads.map(
    ({ name, namespace, resource }) => `get ${namespace}/${resource}/${name}`
  );
  const schedules = personalBackups.flatMap(
    ({ backup, namespace, restore, verify }) =>
      [backup, verify, restore].flatMap((run) =>
        run ? [`get ${namespace}/cronjobs/${run.name}`] : []
      )
  );
  expect(grants.toSorted()).toEqual(
    [
      ...[...workloads, ...schedules].map(
        (grant) => `console-personal-overview ${grant}`
      ),
      ...workloads.map((grant) => `console-personal-fleet ${grant}`),
      "console-personal-overview patch agents/configmaps/console-overview-evidence",
      "console-personal-fleet patch agents/configmaps/console-fleet-snapshot",
    ].toSorted()
  );
});

it("ships suspended, isolated and outside the home render", () => {
  const jobs = trial.filter(({ kind }) => kind === "CronJob");
  expect(jobs.map(({ spec }) => spec?.suspend)).toEqual([true, true]);
  for (const job of jobs) {
    const text = JSON.stringify(job.spec?.jobTemplate);
    expect(text).toContain('"app":"console-personal-publisher"');
    expect(text).toContain("@sha256:REPLACE_WITH_SIGNED_IMAGE_DIGEST");
  }
  const policies = trial.filter(({ kind }) => kind === "NetworkPolicy");
  // Kubernetes API and DNS only: no metrics or kubelet path.
  expect(policies.map(({ spec }) => spec?.egress?.length)).toEqual([2, 2]);
  expect(JSON.stringify(policies)).not.toMatch(/8428|10250/u);
  const baseline = home.find(
    ({ kind, metadata }) =>
      kind === "NetworkPolicy" && metadata.name === "agents-egress-default"
  );
  expect(
    baseline?.spec?.podSelector?.matchExpressions?.find(
      ({ key }) => key === "app"
    )?.values
  ).toContain("console-personal-publisher");
  expect(
    home.filter(({ metadata }) => metadata.name.startsWith("console-personal-"))
  ).toEqual([]);
});

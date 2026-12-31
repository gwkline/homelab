import { Effect, Schema } from "effect";

import type {
  EvidenceInputs,
  InputFailure,
} from "../server/src/overview-evidence-inputs.ts";
import { epoch, iso } from "../server/src/overview-evidence-time.ts";

export const now = epoch("2026-12-28T12:00:00Z");
export const at = (hours: number) => iso(now - hours * 3_600_000);
export const gib = 1024 ** 3;
export const head = "a".repeat(40);
export const deployed = "b".repeat(40);

const cron = (name: string, suspend: boolean, uid = name, age = 4) => ({
  metadata: { creationTimestamp: at(age), name, uid },
  spec: { suspend },
});
const run = (name: string, uid = name, age = 1, type = "Complete") => ({
  metadata: {
    creationTimestamp: at(3),
    name: `${name}-test`,
    ownerReferences: [{ controller: true, kind: "CronJob", name, uid }],
    uid: `${uid}-job`,
  },
  status: {
    conditions: [{ lastTransitionTime: at(age), status: "True", type }],
  },
});
const seed = {
  metadata: {
    annotations: { "cronjob.kubernetes.io/instantiate": "manual" },
    creationTimestamp: at(2),
    name: "nas-backup-seed",
    uid: "seed",
  },
  status: { active: 1 },
};

interface Fixture {
  denied?: boolean;
  ssd?: "stale" | "inconsistent" | "missing";
  recreation?: boolean;
  missingDrill?: boolean;
  deployRecord?: boolean;
  podSampleOffsetMs?: number;
}

export const fixture = (settings: Fixture = {}): EvidenceInputs => {
  const parse = <A>(schema: Schema.Decoder<A>, data: unknown) =>
    Schema.decodeUnknownEffect(schema)(data).pipe(
      Effect.mapError((): InputFailure => "unavailable")
    );
  const stamp = (age: number) => (now - age * 1000) / 1000;
  return {
    get: (path, schema) => {
      const name = path.split("/").at(-1) ?? "";
      if (name === "deployer-rollback") {
        return parse(schema, {
          metadata: {
            annotations:
              settings.deployRecord === false
                ? {}
                : {
                    "deployer.homelab/pass": JSON.stringify({
                      checked: at(0.1),
                      head,
                      status: "done",
                      workT3code: "deferred",
                    }),
                  },
          },
        });
      }
      if (name === "work-t3code") {
        return parse(schema, {
          metadata: {
            annotations: {
              "deployer.homelab/revision": head,
              "deployer.homelab/synced-at": at(1),
              "deployer.homelab/synced-revision": deployed,
            },
          },
        });
      }
      if (path.includes("/database/") && settings.denied) {
        return Effect.fail("denied");
      }
      if (name === "nas-restore-drill" && settings.missingDrill) {
        return Effect.fail("absent");
      }
      if (name === "pg-backup" && settings.recreation) {
        return parse(schema, cron(name, false, "new-uid"));
      }
      return parse(
        schema,
        cron(
          name,
          [
            "pg-restore-drill",
            "photos-backup",
            "photos-restore-drill",
          ].includes(name)
        )
      );
    },
    jobs: (ns, schema) => {
      const jobs: Record<string, readonly unknown[]> = {
        agents: [
          run("executor-backup", "executor-backup", 2, "Failed"),
          run("executor-backup"),
        ],
        backup: [seed],
        database: [run("pg-backup")],
      };
      return parse(Schema.Array(schema), jobs[ns] ?? []);
    },
    metric: (name, _now, schema) => {
      const time = stamp(20);
      const ssdSeries = ["data-work-t3code-ssd", "t3state-work-t3code-ssd"].map(
        (claim, idx) => ({
          metric: {
            job: "kubelet",
            namespace: "work",
            node: "agent-1",
            persistentvolumeclaim: claim,
          },
          values: [
            [
              settings.ssd === "stale" ? stamp(121) : time,
              String(
                (40 + (settings.ssd === "inconsistent" ? idx * 2 : idx)) * gib
              ),
            ],
          ],
        })
      );
      const entries = () => {
        if (name.startsWith("kubelet_volume")) {
          return settings.ssd === "missing" ? ssdSeries.slice(0, 1) : ssdSeries;
        }
        if (name.startsWith("kube_node")) {
          return [{ metric: { node: "fixture-node" }, values: [[time, "1"]] }];
        }
        if (name.startsWith("kube_pod_container")) {
          return [
            {
              metric: { container: "work-t3code" },
              values: [[time, String(26 * gib)]],
            },
          ];
        }
        return [
          { metric: { pod: "work-t3code-0" }, values: [[stamp(10_000), "1"]] },
        ];
      };
      return parse(schema, {
        data: { result: entries(), resultType: "matrix" },
        status: "success",
      });
    },
    workPodStats: (schema) =>
      parse(schema, {
        pods: [
          {
            "ephemeral-storage": {
              time: iso(now + (settings.podSampleOffsetMs ?? -36_000)),
              usedBytes: 12 * gib,
            },
            podRef: { name: "work-t3code-0", namespace: "work" },
          },
          {
            "ephemeral-storage": { time: at(0.01), usedBytes: 96 * gib },
            podRef: { name: "unrelated", namespace: "work" },
          },
        ],
      }),
  };
};

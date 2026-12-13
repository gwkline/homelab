import type { CronJob } from "@homelab/domain/cronjob";

// The CronJobs the fixture world runs, projected exactly as the console's
// decoder projects a live object: the real factory and deployer manifests'
// names and schedules, the deployer's out-of-band suspension from the
// security audit, one run in flight, and one loop that has never succeeded.
// Readings the API omits (a default concurrency policy, a timestamp that
// never happened) stay absent rather than becoming a false zero.
export const CRONJOBS: readonly CronJob[] = [
  {
    metadata: {
      creationTimestamp: "2025-09-01T00:00:00Z",
      generation: 12,
      labels: { "factory.gwkline.io/component": "collector" },
      name: "factory-collector",
      namespace: "sandbox",
    },
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 900,
          backoffLimit: 0,
          template: {
            metadata: {
              labels: { "factory.gwkline.io/profile": "collector" },
            },
            spec: {
              containers: [
                {
                  env: [
                    {
                      name: "FACTORY_REPOS",
                      value: "gwkline/homelab,gwkline/launchpad",
                    },
                    // A bare name inherits the value from the pod spec; the
                    // API sends no value for it.
                    { name: "FACTORY_SINCE" },
                    { name: "FACTORY_ELIGIBILITY_LABEL", value: "factory" },
                    { name: "FACTORY_RULE_VERSION", value: "v1" },
                  ],
                  image:
                    "ghcr.io/gwkline/homelab/factory/collector:sha-abc1234",
                  name: "collector",
                },
              ],
              restartPolicy: "Never",
              serviceAccountName: "factory-collector",
            },
          },
          ttlSecondsAfterFinished: 86_400,
        },
      },
      schedule: "5 * * * *",
      startingDeadlineSeconds: 300,
      successfulJobsHistoryLimit: 3,
    },
    status: {
      active: [],
      lastScheduleTime: "2026-12-08T10:05:00Z",
      lastSuccessfulTime: "2026-12-08T10:05:41Z",
    },
  },
  {
    metadata: {
      creationTimestamp: "2025-09-01T00:00:00Z",
      generation: 5,
      name: "deployer",
      namespace: "agents",
    },
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 280,
          backoffLimit: 0,
          template: {
            metadata: { labels: { app: "deployer" } },
            spec: {
              containers: [
                {
                  command: ["sh", "/opt/deployer/deploy.sh"],
                  image: "ghcr.io/gwkline/homelab/ops:sha-def5678",
                  name: "deployer",
                },
              ],
              restartPolicy: "Never",
              serviceAccountName: "deployer",
            },
          },
          ttlSecondsAfterFinished: 3600,
        },
      },
      schedule: "*/5 * * * *",
      startingDeadlineSeconds: 60,
      successfulJobsHistoryLimit: 1,
      // Suspended out of band since the work-SSD migration; the manifest
      // deliberately leaves suspend unset so an operator's setting survives.
      suspend: true,
    },
    status: {
      active: [],
      lastScheduleTime: "2026-11-18T07:00:00Z",
      lastSuccessfulTime: "2026-11-18T07:00:57Z",
    },
  },
  {
    metadata: {
      creationTimestamp: "2025-09-01T00:00:00Z",
      generation: 9,
      labels: { "factory.gwkline.io/component": "medic" },
      name: "factory-medic",
      namespace: "sandbox",
    },
    spec: {
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 900,
          template: {
            metadata: {
              labels: {
                "factory.gwkline.io/component": "medic",
                "factory.gwkline.io/profile": "reviewer",
              },
            },
            spec: {
              containers: [
                {
                  command: ["/reviewer/run-medic.sh"],
                  env: [
                    { name: "FACTORY_REPO", value: "gwkline/homelab" },
                    { name: "FACTORY_MEDIC_MAX_ATTEMPTS", value: "3" },
                  ],
                  image: "ghcr.io/gwkline/homelab/factory/reviewer:sha-med1234",
                  name: "medic",
                },
              ],
              restartPolicy: "Never",
              serviceAccountName: "factory-reviewer",
            },
          },
        },
      },
      schedule: "41 * * * *",
    },
    status: {
      active: [],
      lastScheduleTime: "2026-12-08T10:41:00Z",
      lastSuccessfulTime: "2026-12-08T10:41:38Z",
    },
  },
  {
    metadata: {
      creationTimestamp: "2025-09-01T00:00:00Z",
      generation: 7,
      labels: { "factory.gwkline.io/component": "orchestrator" },
      name: "factory-orchestrator",
      namespace: "sandbox",
    },
    spec: {
      concurrencyPolicy: "Forbid",
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 3900,
          template: {
            metadata: {
              labels: { "factory.gwkline.io/component": "orchestrator" },
            },
            spec: {
              containers: [
                {
                  env: [{ name: "FACTORY_REPO", value: "gwkline/homelab" }],
                  image:
                    "ghcr.io/gwkline/homelab/factory/orchestrator:sha-orc5678",
                  name: "orchestrator",
                },
              ],
              restartPolicy: "Never",
              serviceAccountName: "factory-orchestrator",
            },
          },
        },
      },
      schedule: "*/10 * * * *",
    },
    status: {
      // The Job this tick started is still running.
      active: [
        {
          apiVersion: "batch/v1",
          kind: "Job",
          name: "factory-orchestrator-29384",
          namespace: "sandbox",
        },
      ],
      lastScheduleTime: "2026-12-08T10:30:00Z",
      lastSuccessfulTime: "2026-12-08T10:20:52Z",
    },
  },
  {
    metadata: {
      creationTimestamp: "2026-11-01T09:00:00Z",
      generation: 2,
      name: "factory-stats-snapshot",
      namespace: "agents",
    },
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 300,
          backoffLimit: 0,
          template: {
            metadata: { labels: { app: "factory-stats-snapshot" } },
            spec: {
              containers: [
                {
                  command: [
                    "node",
                    "-e",
                    "fetch('http://panel-http.agents.svc.cluster.local:3000/api/factory/stats/rollup').then((r) => r.json())",
                  ],
                  image: "ghcr.io/gwkline/homelab/panel:sha-pan9012",
                  name: "snapshot",
                },
              ],
              priorityClassName: "homelab-batch",
              restartPolicy: "Never",
            },
          },
          ttlSecondsAfterFinished: 604_800,
        },
      },
      schedule: "53 23 * * 0",
      startingDeadlineSeconds: 3600,
      successfulJobsHistoryLimit: 3,
    },
    status: {
      active: [],
      // Every tick has failed, so the API reports a schedule time and no
      // success time at all.
      lastScheduleTime: "2026-11-30T23:53:00Z",
    },
  },
];

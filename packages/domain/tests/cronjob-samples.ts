// Projections of the CronJobs this cluster runs, one per manifest
// under deploy/factory, with the live suspension and last-success
// readings recorded in docs/security-audit-2026-11-19.md. The timestamps
// stand in for the API's times on those objects.
const collector = {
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
          metadata: { labels: { "factory.gwkline.io/profile": "collector" } },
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
                ],
                image: "ghcr.io/gwkline/homelab/factory/collector:sha-abc1234",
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
    suspend: false,
  },
  status: {
    active: [],
    lastScheduleTime: "2026-12-09T00:05:00Z",
    lastSuccessfulTime: "2026-12-09T00:05:41Z",
  },
};

const deployer = {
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
        activeDeadlineSeconds: 210,
        backoffLimit: 0,
        template: {
          metadata: { labels: { app: "deployer" } },
          spec: {
            containers: [
              {
                command: ["node", "/usr/local/lib/deployer/deploy.mjs"],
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
    schedule: "*/3 * * * *",
    startingDeadlineSeconds: 20,
    successfulJobsHistoryLimit: 1,
    suspend: true,
  },
  status: {
    active: [],
    lastScheduleTime: "2026-11-18T07:00:00Z",
    lastSuccessfulTime: "2026-11-18T07:00:57Z",
  },
};

export { collector, deployer };

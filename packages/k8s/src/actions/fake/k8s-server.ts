import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";

import { Effect } from "effect";
import type { Scope } from "effect";

// The in-process API server the action tests (and a later page's integration
// test) drive: a real HTTP server with a job and cronjob store that records
// every request, injects a failure on demand, and honours `dryRun=All` by
// answering without writing. The dry-run proof depends on that store, so it
// lives in code rather than in a scripted expectation.

export const JOB_NAME = "adhoc-worker";
export const CRONJOB_NAME = "factory-collector";

export interface CronJobJson {
  readonly metadata: {
    readonly creationTimestamp: string;
    readonly name: string;
    readonly namespace: string;
  };
  readonly spec: {
    readonly jobTemplate: {
      readonly spec: {
        readonly template: {
          readonly spec: {
            readonly containers: readonly {
              readonly image: string;
              readonly name: string;
            }[];
            readonly restartPolicy: "Never" | "OnFailure";
          };
        };
      };
    };
    readonly schedule: string;
    readonly suspend: boolean;
  };
}

export const cronJobJson = (suspended: boolean): CronJobJson => ({
  metadata: {
    creationTimestamp: "2026-12-09T00:00:00Z",
    name: CRONJOB_NAME,
    namespace: "sandbox",
  },
  spec: {
    jobTemplate: {
      spec: {
        template: {
          spec: {
            containers: [{ image: "collector:latest", name: "collector" }],
            restartPolicy: "Never",
          },
        },
      },
    },
    schedule: "5 * * * *",
    suspend: suspended,
  },
});

export const jobJson: Record<string, unknown> = {
  metadata: {
    creationTimestamp: "2026-12-09T00:00:00Z",
    name: JOB_NAME,
    namespace: "sandbox",
  },
  spec: {
    template: {
      spec: { containers: [{ image: "busybox:1.36", name: "worker" }] },
    },
  },
  status: {},
};

export const manifest = {
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: { name: JOB_NAME, namespace: "sandbox" },
  spec: {
    template: {
      spec: {
        containers: [{ image: "busybox:1.36", name: "worker" }],
        restartPolicy: "Never",
      },
    },
  },
};

export const MANIFEST_BODY = JSON.stringify(manifest);
export const SUSPEND_BODY = JSON.stringify({ spec: { suspend: true } });
export const STATUS_BODY = { kind: "Status", status: "Failure" };

interface Recorded {
  readonly authorization: string;
  readonly body: string;
  readonly contentType: string;
  readonly method: string;
  readonly url: string;
}

interface Failure {
  readonly body: unknown;
  readonly method: string;
  readonly status: number;
}

export interface FakeK8s {
  readonly close: Effect.Effect<null>;
  readonly cronjobs: Map<string, CronJobJson>;
  readonly failNext: Failure[];
  readonly jobs: Map<string, Record<string, unknown>>;
  readonly port: number;
  readonly requests: Recorded[];
}

const JOB_PATH =
  /^\/apis\/batch\/v1\/namespaces\/[^/]+\/jobs(?:\/(?<job>[^/]+))?$/u;
const CRONJOB_PATH =
  /^\/apis\/batch\/v1\/namespaces\/[^/]+\/cronjobs\/(?<cronjob>[^/]+)$/u;

const respond = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const statusBody = (name: string) => ({
  apiVersion: "v1",
  kind: "Status",
  metadata: { name },
  status: "Success",
});

const takeFailure = (
  failures: Failure[],
  method: string
): Failure | undefined => {
  const at = failures.findIndex((failure) => failure.method === method);
  return at === -1 ? undefined : failures.splice(at, 1)[0];
};

export const startFakeK8s = (): Effect.Effect<FakeK8s, never, Scope.Scope> =>
  Effect.suspend(() => {
    const requests: Recorded[] = [];
    const jobs = new Map<string, Record<string, unknown>>();
    const cronjobs = new Map<string, CronJobJson>();
    const failNext: Failure[] = [];

    const createRoute = (dryRun: boolean, res: ServerResponse): void => {
      if (!dryRun) {
        jobs.set(JOB_NAME, jobJson);
      }
      respond(res, 201, jobJson);
    };

    const deleteRoute = (
      name: string,
      dryRun: boolean,
      res: ServerResponse
    ): void => {
      if (!dryRun) {
        jobs.delete(name);
      }
      respond(res, 200, statusBody(name));
    };

    const patchRoute = (
      name: string,
      dryRun: boolean,
      res: ServerResponse
    ): void => {
      const current = cronjobs.get(name);
      if (current === undefined) {
        respond(res, 404, STATUS_BODY);
        return;
      }
      const updated: CronJobJson = {
        ...current,
        spec: { ...current.spec, suspend: !current.spec.suspend },
      };
      if (!dryRun) {
        cronjobs.set(name, updated);
      }
      respond(res, 200, updated);
    };

    const handle = (
      method: string,
      rawUrl: string,
      authorization: string,
      contentType: string,
      body: string,
      res: ServerResponse
    ): void => {
      requests.push({ authorization, body, contentType, method, url: rawUrl });
      const url = new URL(rawUrl, "http://fixture");
      const dryRun = url.searchParams.get("dryRun") === "All";
      const failure = takeFailure(failNext, method);
      if (failure !== undefined) {
        respond(res, failure.status, failure.body);
        return;
      }
      const job = JOB_PATH.exec(url.pathname);
      if (method === "POST" && job !== null && job.groups?.job === undefined) {
        createRoute(dryRun, res);
        return;
      }
      if (method === "DELETE" && job?.groups?.job !== undefined) {
        deleteRoute(decodeURIComponent(job.groups.job), dryRun, res);
        return;
      }
      const cron = CRONJOB_PATH.exec(url.pathname);
      if (method === "PATCH" && cron?.groups?.cronjob !== undefined) {
        patchRoute(decodeURIComponent(cron.groups.cronjob), dryRun, res);
        return;
      }
      respond(res, 404, STATUS_BODY);
    };

    const server: Server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: unknown) => {
        body += String(chunk);
      });
      req.on("end", () => {
        handle(
          req.method ?? "",
          req.url ?? "",
          req.headers.authorization ?? "",
          req.headers["content-type"] ?? "",
          body,
          res
        );
      });
    });

    const listen = Effect.callback<FakeK8s>((resume) => {
      server.once("error", (error) => resume(Effect.die(error)));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port =
          typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({
            close: Effect.callback<null>((closed) => {
              server.close(() => closed(Effect.succeed(null)));
            }),
            cronjobs,
            failNext,
            jobs,
            port,
            requests,
          })
        );
      });
    });
    return Effect.acquireRelease(listen, (api) => api.close);
  });

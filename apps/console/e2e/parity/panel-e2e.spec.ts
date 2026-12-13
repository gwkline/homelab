// PN-09: the old panel's end-to-end smoke script, claim by claim, against
// the new console. Every test name quotes the claim it inherited from
// scripts/panel-e2e-smoke.sh, so a failure says which old guarantee broke.
// Where the console deliberately differs — it serves state over RPC
// streams and a UI, not the panel's HTTP routes — the test stays with a
// skip reason that quotes the old claim instead of disappearing.
import { expect } from "playwright/test";

import { test } from "./harness.ts";

const MACHINES = [
  "agent-1",
  "agent-2",
  "agent-3",
  "build-1",
  "server",
] as const;

test("the panel became Ready and answered on its port", async ({
  console,
  request,
}) => {
  const home = await request.get(console.url);
  expect(home.status()).toBe(200);
  // The console's readiness replaces the old pod's `/` probe: it says the
  // fold is live and how many machines it has actually seen, so a fold
  // that never connected cannot answer ok.
  await expect
    .poll(async () => {
      const ready = await request.get(`${console.url}/readyz`);
      return ready.status() === 200 ? ready.text() : ready.status();
    })
    .toBe("ok machines=5");
});

test("GET /api/cluster listed nodes and pods cluster-wide", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/machines`);
  const machines = page.getByRole("table", {
    name: "Machines in this cluster",
  });
  await expect(machines).toBeVisible();
  await expect(machines.getByRole("row")).toHaveCount(MACHINES.length + 1);
  await Promise.all(
    MACHINES.map((name) =>
      expect(machines.getByRole("link", { exact: true, name })).toBeVisible()
    )
  );
  // Status wording is part of the old claim: the list must say why a node
  // is out of service, not merely colour it.
  await expect(machines.getByRole("row", { name: /agent-3/u })).toContainText(
    "NotReady"
  );
  await expect(machines.getByRole("row", { name: /agent-1/u })).toContainText(
    "Cordon"
  );

  // The old state route counted pods per namespace. The machine detail
  // shows the same cross-namespace pod set, grouped by the node it runs
  // on; agent-2 carries the sandbox workloads.
  await page.goto(`${console.url}/machines/agent-2`);
  await expect(
    page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Machines" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: "agent-2" })
  ).toBeVisible();
  const pods = page.getByRole("table", { name: "Pods on this machine" });
  await expect(pods).toBeVisible();
  await Promise.all(
    ["crashy", "done-job", "worker-x"].map((name) =>
      expect(pods.getByText(name, { exact: true })).toBeVisible()
    )
  );
  await expect(pods.getByRole("row", { name: /sandbox/u })).toHaveCount(3);
});

test("POST /api/jobs is gone: 404, nothing created", async ({
  console,
  page,
  request,
}) => {
  const before = await request.get(`${console.url}/readyz`);
  const beforeBody = await before.text();
  const posted = await request.post(`${console.url}/api/jobs`, {
    data: { command: "echo hi" },
  });
  expect(posted.status()).toBe(404);
  // The old launcher was the browser's only way to create a Job; with
  // the route gone the console's own state is unchanged.
  const after = await request.get(`${console.url}/readyz`);
  expect(await after.text()).toBe(beforeBody);
  await page.goto(`${console.url}/machines`);
  await expect(
    page
      .getByRole("table", { name: "Machines in this cluster" })
      .getByRole("row")
  ).toHaveCount(MACHINES.length + 1);
});

test("the panel pod ran as ServiceAccount panel with the mounted cluster CA (in-cluster loadConfig path)", () => {
  test.skip(
    true,
    "the parity suite boots the fixture boundaries, so there is no API server, ServiceAccount or mounted CA to inspect; deployment identity belongs to the cluster manifests (SP-23) and the panel-e2e kind job, not a browser test"
  );
});

test("GET /api/state returned the seeded Job and CronJob", () => {
  test.skip(
    true,
    "the console has no /api/state route: sandbox Jobs and CronJobs arrive through the Jobs and CronJobs RPC feeds and pages, which are not present on this branch; packages/fixtures/src/kinds/job.ts and cronjob.ts carry the data those pages will serve"
  );
});

test("RBAC probes matched deploy/panel/base", () => {
  test.skip(
    true,
    "RBAC probes need a live kind cluster and kubectl as the panel ServiceAccount (create/list/delete Jobs, get/list/patch CronJobs, list nodes and pods cluster-wide, and the denials for Job watch, CronJob create, node get and Secrets); this browser suite drives the fixture world instead"
  );
});

test("mutations without a bearer token are refused (401)", () => {
  test.skip(
    true,
    "the console's mutations are RPCs guarded by the caller middleware, and PN-01 already ports the panel's auth decision as unit parity; no mutating RPC exists on this branch for a browser to call without a token"
  );
});

test("PATCH /api/cronjobs/:name toggles suspend on the live CronJob", () => {
  test.skip(
    true,
    "the console deliberately re-expresses cron suspend/resume as an authenticated RPC action on the CronJobs page (PN-05), not this HTTP route; the CronJobs page is not present on this branch"
  );
});

test("DELETE /api/jobs/:name removes the live Job", () => {
  test.skip(
    true,
    "the console deliberately re-expresses Job delete as an authenticated RPC action on the Jobs page (PN-05), not this HTTP route; the Jobs page is not present on this branch"
  );
});

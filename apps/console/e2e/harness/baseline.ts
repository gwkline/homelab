import type { Page } from "playwright";

export const baseline = [
  ["overview", "/", "text=sandbox/reindex-failed"],
  ["apps", "/workloads", "text=Keeps restarting after exiting"],
  [
    "deployment",
    "/workloads/agents/Deployment/knowledge-embedder",
    "text=Waiting for an update",
  ],
  [
    "revision",
    "/workloads/agents/ReplicaSet/knowledge-embedder-7c8d9e0f2",
    "text=Rollout blocked",
  ],
  ["failing", "/workloads/sandbox/Job/crashy", "text=1 of 3 containers ready"],
  [
    "standalone",
    "/workloads/sandbox/Standalone/builder-7",
    "text=1 of 1 container ready",
  ],
  ["network", "/services", "text=panel.example.test"],
  ["service", "/services/agents/panel", "text=Selector-matched pods"],
  ["jobs", "/jobs", "text=BackoffLimitExceeded"],
  [
    "schedule",
    "/jobs/sandbox/CronJob/nightly-run?uid=fixture-cron-nightly",
    "text=Reported Job history",
  ],
  [
    "job",
    "/jobs/sandbox/Job/reindex-failed?uid=fixture-job-failed",
    "text=BackoffLimitExceeded",
  ],
  ["issues", "/issues", "text=Container restarting"],
  ["events", "/events", "text=NodeNotReady"],
  ["machines", "/machines", "text=agent-3"],
  ["machine", "/machines/server", '[aria-label="Conditions for server"]'],
  ["storage", "/storage", 'a[href*="claim=pg-primary"]:visible'],
  [
    "volume",
    "/storage?namespace=database&claim=pg-primary&range=6h",
    '[aria-label*="Kubelet-reported used bytes"]',
  ],
  ["host", "/storage?range=7d", "text=Some host storage readings incomplete"],
  [
    "directory",
    "/storage?disk=fixture-worktree&range=7d",
    "text=Some host storage readings incomplete",
  ],
  ["pods", "/pods", "text=CrashLoopBackOff"],
  ["pod", "/pods/sandbox/mixed-ready", "text=Live Warning Events feed"],
  ["logs", "/pods/sandbox/mixed-ready", "text=Live Warning Events feed"],
  ["namespaces", "/namespaces", "text=cosign-system"],
  ["namespace", "/namespaces/sandbox", "text=Browse services"],
  ["knowledge", "/knowledge", "text=Search indexed knowledge"],
  ["results", "/knowledge", "text=Search indexed knowledge"],
  ["gallery", "/gallery", "text=Design gallery"],
  ["missing", "/no-such-page", "text=Page not found"],
  ["disconnected", "/issues", "text=Reconnecting · showing last observed pods"],
] as const;

// Model the cluster watch losing its upstream while the Console RPC
// stays connected and continues serving last-known pod observations.
export const reconnectingPods = (page: Page) =>
  page.routeWebSocket("**/rpc", (route) => {
    const upstream = route.connectToServer();
    upstream.onMessage((frame) => {
      if (typeof frame === "string" && frame.includes('"pods":[')) {
        route.send(
          frame.replaceAll('"status":"live"', '"status":"reconnecting"')
        );
      } else {
        route.send(frame);
      }
    });
  });

export const reveal = async (page: Page, name: string) => {
  // Host inventory loads independently of the volume snapshot and history.
  if (name === "storage" || name === "volume") {
    await page.getByText("Some host storage readings incomplete").waitFor();
  }
  if (name === "host" || name === "directory") {
    await page.getByText("Some host storage readings incomplete").click();
    await page
      .getByText(name === "host" ? "Sort by name" : "Close directory detail")
      .waitFor();
  }
  if (["storage", "volume", "host", "directory"].includes(name)) {
    await page.locator(".storage-results").waitFor();
    await page
      .getByText("Loading range comparisons…")
      .waitFor({ state: "hidden" });
  }
  if (name === "logs") {
    await page.getByRole("button", { name: "Open logs" }).click();
    await page.getByText("synthetic container message 100").first().waitFor();
  }
  if (name === "results") {
    await page.getByRole("searchbox").fill("synthetic query text");
    await page.getByRole("searchbox").press("Enter");
    await page.locator(".knowledge-result").first().waitFor();
  }
};

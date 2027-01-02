import { expect } from "playwright/test";
import type { Page, TestInfo } from "playwright/test";

import { test } from "../parity/harness.ts";
import { faults } from "./machines-faults.ts";
import {
  link,
  rowOf,
  settle,
  startFleetConsole,
  writeFixture,
} from "./machines-journey.ts";

const alert = (page: Page, text: string) =>
  page.getByRole("alert").filter({ hasText: text });

const fleetRegion = (page: Page) =>
  page.getByRole("region", { name: "Fleet role & compute" });

const openAssessment = async (page: Page) => {
  await page
    .getByRole("button", { name: "What if this host is offline?" })
    .click();
  return page.locator("#machine-offline-assessment");
};

const sections = {
  load: (page: Page) =>
    page.getByRole("region", { name: "Actual utilization" }),
  pods: (page: Page) =>
    page.getByRole("region", { name: "Pods on this machine" }),
};

// Opening Chat from a panel page changes the URL, not what the panel shows.
const openChatBeside = async (page: Page, width: number) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search commands" }).fill("Chat");
  await page.getByRole("option", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/ask$/u);
  if (width < 600) {
    await page.getByRole("button", { name: "Show Console panel" }).click();
  }
};

const besideChat = [
  {
    failure: "The cluster is unreachable.",
    path: "/machines?sort=status",
    tag: "WatchMachines",
  },
  {
    failure: "Fleet snapshot unavailable",
    path: "/machines?sort=status",
    tag: "GetMachineFleetSnapshot",
  },
  {
    failure: "The cluster is unreachable.",
    path: "/machines/agent-1",
    tag: "WatchMachines",
  },
  {
    failure: "Fleet snapshot unavailable",
    path: "/machines/agent-1",
    tag: "GetMachineFleetSnapshot",
  },
  {
    failure: "The load query failed.",
    path: "/machines/agent-1",
    tag: "GetMachineLoad",
  },
  {
    failure: "Instances unavailable.",
    path: "/machines/agent-1",
    tag: "WatchMachinePods",
  },
] as const;

const crashes = [
  {
    failure: (page: Page) => alert(page, "The cluster is unreachable."),
    path: "/machines",
    recovered: (page: Page) => link(page, "agent-1"),
    survives: [],
    tag: "WatchMachines",
  },
  {
    failure: (page: Page) =>
      page
        .getByRole("status")
        .filter({ hasText: "Fleet snapshot unavailable" }),
    path: "/machines",
    recovered: (page: Page) =>
      page.getByText("Pending enrollment: pending-desktop"),
    survives: [(page: Page) => link(page, "agent-1")],
    tag: "GetMachineFleetSnapshot",
  },
  {
    failure: (page: Page) => alert(page, "The cluster is unreachable."),
    path: "/machines/agent-1",
    recovered: fleetRegion,
    survives: [],
    tag: "WatchMachines",
  },
  {
    failure: (page: Page) => alert(page, "Instances unavailable."),
    path: "/machines/agent-1",
    recovered: sections.pods,
    survives: [fleetRegion, sections.load],
    tag: "WatchMachinePods",
  },
  {
    failure: (page: Page) =>
      page
        .getByRole("status")
        .filter({ hasText: "Fleet snapshot unavailable" }),
    path: "/machines/agent-1",
    recovered: (page: Page) =>
      fleetRegion(page).getByText("Enrolled", { exact: true }),
    survives: [fleetRegion, sections.load, sections.pods],
    tag: "GetMachineFleetSnapshot",
  },
  {
    failure: (page: Page) => alert(page, "The load query failed."),
    path: "/machines/agent-1",
    recovered: sections.load,
    survives: [fleetRegion, sections.pods],
    tag: "GetMachineLoad",
  },
];

for (const width of [390, 1440]) {
  test.describe(`Machines disconnects and crashes at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    for (const [name, journey] of [
      [
        "a dropped feed stops the list vouching for offline impact",
        async (page: Page, url: string, info: TestInfo) => {
          const rpc = await faults(page);
          await page.goto(`${url}/machines`);
          const row = await rowOf(page, width, "agent-3");
          await expect(row.getByText("No outage reported")).toBeVisible();
          await rpc.disconnect();
          await expect(row.getByText("Not verified")).toBeVisible();
          await expect(row.getByText("No outage reported")).toHaveCount(0);
          await settle(page, width, info, "list-offline-reconnecting");
          rpc.reconnect();
          await expect(row.getByText("No outage reported")).toBeVisible();
        },
      ],
      [
        "a dropped feed withdraws the detail page's quorum claim",
        async (page: Page, url: string, info: TestInfo) => {
          const rpc = await faults(page);
          await page.goto(`${url}/machines/agent-3`);
          const assessment = await openAssessment(page);
          const survivors = assessment.getByText(
            "A ready replica runs elsewhere."
          );
          const remaining = (count: string) =>
            expect(assessment).toContainText(
              new RegExp(`Voting servers remaining:\\s*${count}`, "u")
            );
          await remaining("2 of 3");
          await expect(survivors).toBeVisible();
          await rpc.disconnect();
          await remaining("Unknown");
          await expect(survivors).toHaveCount(0);
          await assessment.scrollIntoViewIfNeeded();
          await settle(page, width, info, "detail-offline-reconnecting");
          rpc.reconnect();
          await remaining("2 of 3");
          await expect(survivors).toBeVisible();
        },
      ],
      [
        "a feed that crashes after data keeps rows, unverified, with a retry",
        async (page: Page, url: string, info: TestInfo) => {
          const rpc = await faults(page);
          await page.goto(`${url}/machines`);
          const row = await rowOf(page, width, "agent-3");
          await expect(row.getByText("No outage reported")).toBeVisible();
          rpc.crash("WatchMachines");
          const failure = alert(page, "The cluster is unreachable.");
          await expect(failure).toBeVisible();
          await expect(row.getByText("Not verified")).toBeVisible();
          await settle(page, width, info, "list-crashed-after-data");
          await failure.getByRole("link", { name: "Retry" }).click();
          await expect(failure).toHaveCount(0);
        },
      ],
    ] as const) {
      test(name, async ({ page }, info) => {
        const path = info.outputPath("fleet-snapshot.json");
        writeFixture(path, "retained");
        const server = await startFleetConsole(path);
        // slop: the Playwright child-process adapter must close on assertion failure.
        try {
          await journey(page, server.url, info);
        } finally {
          await server.close();
        }
      });
    }

    for (const { failure, path, recovered, survives, tag } of crashes) {
      test(`a crashed ${tag} on ${path} fails only its section and retries`, async ({
        console,
        page,
      }, info) => {
        const rpc = await faults(page);
        rpc.break(tag);
        await page.goto(`${console.url}${path}#main`);
        await expect(failure(page)).toBeVisible();
        await Promise.all(
          survives.map((section) => expect(section(page)).toBeVisible())
        );
        await expect(alert(page, "Page failed.")).toHaveCount(0);
        await settle(
          page,
          width,
          info,
          `crash-${tag}-${path.split("/").length}`
        );
        rpc.repair();
        await failure(page).getByRole("link", { name: "Retry" }).click();
        await expect(recovered(page)).toBeVisible();
        await expect(failure(page)).toHaveCount(0);
      });
    }

    for (const { failure, path, tag } of besideChat) {
      test(`Retry beside Chat keeps ${path} after a crashed ${tag}`, async ({
        console,
        page,
      }, info) => {
        const rpc = await faults(page);
        rpc.hold(tag);
        await page.goto(`${console.url}${path}`);
        const panel = page.locator("#main");
        const notice = panel
          .locator('[role="alert"], [role="status"]')
          .filter({ hasText: failure });
        await openChatBeside(page, width);
        rpc.failHeld(tag);
        await expect(notice).toBeVisible();
        await settle(page, width, info, `beside-chat-${tag}`);
        rpc.reconnect();
        await notice.getByRole("link", { name: "Retry" }).click();
        await expect(page).toHaveURL(`${console.url}${path}`);
        await expect(panel.getByRole("heading", { level: 1 })).toHaveText(
          /^(?:Machines|agent-1)/u
        );
        await expect(notice).toHaveCount(0);
      });
    }

    test("Reload beside Chat keeps the machine that failed to load", async ({
      console,
      page,
    }) => {
      await page.goto(`${console.url}/machines`);
      await expect(link(page, "agent-1")).toBeVisible();
      await page.route("**/*.js", (route) => route.abort());
      await link(page, "agent-1").click();
      const failure = alert(page, "Page failed.");
      await expect(failure).toBeVisible();
      await page.unroute("**/*.js");
      await openChatBeside(page, width);
      await failure.getByRole("link", { name: "Reload" }).click();
      await expect(page).toHaveURL(`${console.url}/machines/agent-1`);
      await expect(fleetRegion(page)).toBeVisible();
    });

    test("a page that fails to load offers a working reload", async ({
      console,
      page,
    }, info) => {
      await page.goto(`${console.url}/machines`);
      await expect(link(page, "agent-1")).toBeVisible();
      await page.route("**/*.js", (route) => route.abort());
      await link(page, "agent-1").click();
      const failure = alert(page, "Page failed.");
      await expect(failure).toBeVisible();
      await settle(page, width, info, "page-failed");
      await page.unroute("**/*.js");
      await failure.getByRole("link", { name: "Reload" }).click();
      await expect(fleetRegion(page)).toBeVisible();
    });
  });
}

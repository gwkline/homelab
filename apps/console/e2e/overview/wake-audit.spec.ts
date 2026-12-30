import type { AuditEntry } from "@homelab/api/actions";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const audit = {
  action: "WakeMachine",
  actor: "owner",
  at: "2027-01-20T12:00:00.000Z",
  id: "fixture-wake",
  phase: "succeeded",
  target: { name: "desktop", namespace: "wake-on-lan" },
} satisfies AuditEntry;

for (const width of [390, 1440]) {
  test(`Wake audit handles a slow read, failure, retry and denial at ${width}px`, async ({
    console,
    page,
  }, info) => {
    await page.setViewportSize({ height: 900, width });
    const respond = Promise.withResolvers<null>();
    let reply: "slow" | "recovered" | "denied" = "slow";
    const calls: string[] = [];
    await page.route(/\/rpc\/actions\/?$/u, async (route) => {
      const body = route.request().postDataJSON();
      const requests: { readonly id: string; readonly tag: string }[] =
        Array.isArray(body) ? body : [body];
      calls.push(...requests.map(({ tag }) => tag));
      if (reply === "slow") {
        await respond.promise;
        await route.fulfill({ status: 503 });
        return;
      }
      if (reply === "denied") {
        await route.fulfill({ status: 403 });
        return;
      }
      await route.fulfill({
        json: requests.map(
          ({ id, tag }: { readonly id: string; readonly tag: string }) => ({
            _tag: "Exit",
            exit: {
              _tag: "Success",
              value:
                tag === "ListActionAudit"
                  ? [audit, { ...audit, phase: "requested" }]
                  : false,
            },
            requestId: id,
          })
        ),
      });
    });

    const region = page.getByRole("region", { name: "Console action audit" });
    const unavailable = page.getByText("Action audit is unavailable.");
    await (async () => {
      await page.goto(`${console.url}/events`);
      await expect.poll(() => calls).toContain("ListActionAudit");
      await expect(
        page.getByRole("heading", { name: "Activity" })
      ).toBeVisible();
      await expect(region).toHaveCount(0);
      await expect(unavailable).toHaveCount(0);
    })().finally(() => respond.resolve(null));
    await expect(unavailable).toBeVisible();

    reply = "recovered";
    await page.reload();
    await expect(region.getByRole("listitem")).toHaveCount(2);
    await expect(region.getByRole("listitem").first()).toContainText(
      "owner · Wake machine · desktop · succeeded"
    );
    await expect(region.getByRole("listitem").last()).toContainText(
      "owner · Wake machine · desktop · requested"
    );
    await expect(region).not.toContainText("wake-on-lan/desktop");
    await expect(
      page.getByRole("button", { name: "Wake machine" })
    ).toHaveCount(0);
    await region.screenshot({ path: info.outputPath("wake-audit.png") });

    reply = "denied";
    await page.reload();
    await expect(unavailable).toBeVisible();
    await expect(region).toHaveCount(0);
    expect(calls).toContain("ListActionAudit");
    expect(calls).not.toContain("WakeMachine");
  });
}

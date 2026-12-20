import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { baseline, reveal } from "../harness/baseline.ts";
import { test } from "../parity/harness.ts";

for (const [name, route, ready] of baseline.filter(([key]) =>
  ["storage", "volume", "host", "directory"].includes(key)
)) {
  test(`storage review · ${name}`, async ({
    localDiskConsole,
    page,
  }, testInfo) => {
    const fixture = await localDiskConsole();
    await page.goto(fixture.url + route);
    await page.locator(ready).first().waitFor();
    await reveal(page, name);
    await page.addStyleTag({
      content:
        ".shell, .main-col { height: auto !important; overflow: visible !important; } .main { overflow: visible !important; }",
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const capture = async (theme: string, width: number) => {
      await page.setViewportSize({ height: 844, width });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`${name}-${theme}-${width}.png`),
      });
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    };
    if (name === "storage") {
      await page.getByRole("button", { exact: true, name: "Growth" }).click();
      await expect(page.locator(".space-map").first()).toContainText(
        "+3.0 GiB"
      );
      await capture("growth-light", 390);
      await capture("growth-light", 1280);
      await page.getByRole("button", { exact: true, name: "Used" }).click();
    }
    await capture("light", 390);
    await capture("light", 1280);
    await page.getByRole("button", { name: /dark theme/iu }).click();
    await capture("dark", 390);
    await capture("dark", 1280);
    if (name === "storage") {
      await page.getByRole("button", { exact: true, name: "Growth" }).click();
      await capture("growth-dark", 390);
      await capture("growth-dark", 1280);
    }
  });
}

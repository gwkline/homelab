import { safeExecutorReconnect } from "@homelab/api/executor-health";
import { expect, it } from "vitest";

import { executorFixtureDashboard } from "../e2e/parity/executor-health-fixture.ts";

it("allows only the fixed dashboard accounts view in reconnect URLs", () => {
  const link = `${executorFixtureDashboard}/org/personal-fixture/apps/app_fixture-installed?view=accounts`;
  expect(safeExecutorReconnect(link)).toBe(link);
  for (const url of [
    link.replace("https:", "http:"),
    link.replace("executor.", "untrusted."),
    link.replace("https://", "https://user:pass@"),
    link.replace("view=accounts", "next=https://other.example.invalid"),
    link.replace("app_fixture-installed", "%2f%2fother.example.invalid"),
    `${link}#redirect`,
  ]) {
    expect(safeExecutorReconnect(url)).toBeNull();
  }
});

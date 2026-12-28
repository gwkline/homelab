import { readFileSync } from "node:fs";

import { expect, it } from "vitest";
import { parse } from "yaml";

const values = parse(
  readFileSync(new URL("../values.yaml", import.meta.url), "utf-8")
);

it("restricts the operator container and gives non-root tsnet a writable directory", () => {
  expect(values.operatorConfig.securityContext).toMatchObject({
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    runAsNonRoot: true,
    runAsUser: 1000,
    seccompProfile: { type: "RuntimeDefault" },
  });
  expect(values.operatorConfig.extraEnv).toContainEqual({
    name: "XDG_CONFIG_HOME",
    value: "/tmp",
  });
});

it("lets the chart set PROXY_TAGS without a duplicate extraEnv entry", () => {
  expect(values.proxyConfig.defaultTags).toBe("tag:k8s-operator");
  expect(values.operatorConfig.extraEnv).not.toContainEqual(
    expect.objectContaining({ name: "PROXY_TAGS" })
  );
});

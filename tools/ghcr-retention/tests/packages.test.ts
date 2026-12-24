import { assert, it } from "vitest";

import { discoverPackages } from "../src/packages.ts";

it("finds the images the three Dockerfile globs found, in their order", () => {
  const packages = discoverPackages([
    "apps/console/Dockerfile",
    "apps/db/Dockerfile",
    "apps/factory/worker/Dockerfile",
    "apps/factory/collector/Dockerfile",
    "images/ops/Dockerfile",
    "README.md",
  ]);
  assert.deepEqual(packages, [
    "homelab/console",
    "homelab/db",
    "homelab/factory/collector",
    "homelab/factory/worker",
    "homelab/ops",
  ]);
});

it("a Dockerfile nested deeper than the glob is not a package", () => {
  const packages = discoverPackages([
    "apps/console/sub/Dockerfile",
    "apps/factory/worker/nested/Dockerfile",
    "images/ops/extra/Dockerfile",
  ]);
  assert.deepEqual(packages, []);
});

it("the same name under apps and images stays twice, as the shell visited it", () => {
  const packages = discoverPackages([
    "apps/ops/Dockerfile",
    "images/ops/Dockerfile",
  ]);
  assert.deepEqual(packages, ["homelab/ops", "homelab/ops"]);
});

it("sorts names lexically within each group, not across groups", () => {
  assert.deepEqual(
    discoverPackages([
      "images/A/Dockerfile",
      "apps/factory/A/Dockerfile",
      "apps/a/Dockerfile",
      "apps/z/Dockerfile",
      "apps/Z/Dockerfile",
    ]),
    ["homelab/Z", "homelab/a", "homelab/z", "homelab/factory/A", "homelab/A"]
  );
});

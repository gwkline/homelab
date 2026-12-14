import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, it } from "vitest";
import { assert } from "vitest";

const manifest = readFileSync(
  resolve(import.meta.dirname, "../../../deploy/console/base/rbac.yaml"),
  "utf8"
);

describe("Console pod log RBAC", () => {
  it("grants only get on the namespaced pod log subresource", () => {
    const rule = manifest.match(
      /- apiGroups: \[""\]\n    resources: \["pods\/log"\]\n    verbs: \["([^"]+)"\]/u
    );
    assert.isNotNull(rule, "the pod log rule is explicit and narrow");
    assert.equal(rule?.[1], "get");
    assert.notMatch(manifest, /resources: \[[^\]]*pods\/exec/u);
    assert.notMatch(
      manifest,
      /resources: \[[^\]]*pods\/log[^\]]*\]\n    verbs: \[[^\]]*(?:create|update|patch|delete|list|watch)/u
    );
  });
});

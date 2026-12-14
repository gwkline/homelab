import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, it } from "vitest";

const manifest = readFileSync(
  path.resolve(import.meta.dirname, "../../../deploy/console/base/rbac.yaml"),
  "utf-8"
);

describe("Console pod log RBAC", () => {
  it("grants only get on the namespaced pod log subresource", () => {
    const rule = manifest.match(
      /- apiGroups: \[""\]\n {4}resources: \["pods\/log"\]\n {4}verbs: \["(?<verbs>[^"]+)"\]/u
    );
    assert.isNotNull(rule, "the pod log rule is explicit and narrow");
    assert.equal(rule?.groups?.verbs, "get");
    assert.notMatch(manifest, /resources: \[[^\]]*pods\/exec/u);
    assert.notMatch(
      manifest,
      /resources: \[[^\]]*pods\/log[^\]]*\]\n {4}verbs: \[[^\]]*(?:create|update|patch|delete|list|watch)/u
    );
  });
});

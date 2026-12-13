import { it } from "@effect/vitest";
import { assert } from "vitest";

import { nextPageUrl } from "../pagination.ts";

it("nextPageUrl parses Link headers", () => {
  assert.deepEqual(
    nextPageUrl(
      '<https://api.github.com/r/issues?page=2>; rel="next", <https://api.github.com/r/issues?page=5>; rel="last"'
    ),
    "https://api.github.com/r/issues?page=2"
  );
  assert.deepEqual(
    nextPageUrl('<https://api.github.com/r?page=5>; rel="last"'),
    null
  );
  assert.deepEqual(nextPageUrl(null), null);
});

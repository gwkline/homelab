import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Option, Schema } from "effect";

import { Brief, renderBriefSchema } from "../brief.ts";
import "./smoke-test.test.ts";

const normal = {
  issue: { number: 1, title: "test" },
  repository: "owner/repo",
  run_id: "run-1",
};
const repair = { branch: "fix", head_sha: "a".repeat(40), pr: 1 };
const source = { kind: null, path: "file", source_id: null, url: null };
const citation = { id: "K1", source, text: "text", title: "title" };
const knowledge = {
  citations: [citation],
  error: null,
  namespace: "docs",
  status: "ok",
};
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Brief));

test("published brief schema matches the generated schema", () => {
  const schema = readFileSync(
    new URL("../brief.schema.json", import.meta.url),
    "utf-8"
  );
  const generated = renderBriefSchema();
  assert.equal(renderBriefSchema(), generated);
  assert.deepEqual(JSON.parse(generated), JSON.parse(schema));
});

test("brief decoder accepts normal, repair and cited knowledge input", () => {
  for (const fields of [{}, { repair: null }, { repair }, { knowledge }]) {
    assert.ok(Option.isSome(decode(JSON.stringify({ ...normal, ...fields }))));
  }
});

test("brief decoder refuses malformed input and repair handoffs", () => {
  const invalidRepair = [
    { ...repair, pr: 0 },
    { ...repair, branch: "" },
    { ...repair, head_sha: "bad" },
    { ...repair, pr: true },
    { ...repair, failing_logs: null },
    "invalid",
    { branch: "fix", head_sha: "a".repeat(40) },
  ];
  const invalidBrief = [
    ...invalidRepair.map((value) => ({ repair: value })),
    { issue: { number: 0, title: "test" } },
    { repository: "bad" },
    { run_id: "" },
  ];
  for (const fields of invalidBrief) {
    assert.ok(Option.isNone(decode(JSON.stringify({ ...normal, ...fields }))));
  }
});

test("brief decoder enforces nullable knowledge fields", () => {
  for (const field of ["error", "namespace"]) {
    for (const [value, accepted] of [
      [null, true],
      ["value", true],
      [123, false],
    ]) {
      const input = { ...normal, knowledge: { ...knowledge, [field]: value } };
      assert.equal(
        Option.isSome(decode(JSON.stringify(input))),
        accepted,
        field
      );
    }
  }
  for (const field of ["kind", "path", "source_id", "url"]) {
    for (const [value, accepted] of [
      [null, true],
      ["value", true],
      [123, false],
    ]) {
      const citations = [
        { ...citation, source: { ...source, [field]: value } },
      ];
      const input = { ...normal, knowledge: { ...knowledge, citations } };
      assert.equal(
        Option.isSome(decode(JSON.stringify(input))),
        accepted,
        field
      );
    }
  }
});

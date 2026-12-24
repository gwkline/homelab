import { assert, it } from "vitest";

import { evaluateDns, evaluateHttps, evaluateTcp } from "../src/evaluate.ts";
import { formatReport } from "../src/report.ts";
import type { TcpTarget } from "../src/targets.ts";

const openTarget: TcpTarget = {
  expect: "open",
  host: "github.com",
  name: "positive",
  port: 443,
};
const closedTarget: TcpTarget = {
  expect: "closed",
  host: "10.43.0.1",
  name: "negative",
  port: 443,
};

it("an open target passes only when the connection opens", () => {
  assert.isTrue(evaluateTcp(openTarget, { _tag: "Open" }).pass);
  assert.isFalse(evaluateTcp(openTarget, { _tag: "Timeout" }).pass);
  assert.isFalse(
    evaluateTcp(openTarget, { _tag: "Failed", code: "ECONNREFUSED" }).pass
  );
});

it("a closed target passes on any failure mode", () => {
  assert.isTrue(evaluateTcp(closedTarget, { _tag: "Timeout" }).pass);
  assert.isTrue(
    evaluateTcp(closedTarget, { _tag: "Failed", code: "ECONNREFUSED" }).pass
  );
  assert.isFalse(evaluateTcp(closedTarget, { _tag: "Open" }).pass);
});

it("a closed target reports the failure mode it saw", () => {
  assert.deepEqual(
    evaluateTcp(closedTarget, { _tag: "Failed", code: "EHOSTUNREACH" }),
    { name: "negative", pass: true, result: "EHOSTUNREACH" }
  );
});

it("DNS passes only when resolve4 succeeds", () => {
  const target = { host: "github.com", name: "dns" };
  assert.deepEqual(evaluateDns(target, { _tag: "Resolved" }), {
    name: "dns",
    pass: true,
    result: "resolved",
  });
  assert.deepEqual(evaluateDns(target, { _tag: "Failed", code: "ENOTFOUND" }), {
    name: "dns",
    pass: false,
    result: "ENOTFOUND",
  });
});

it("HTTPS passes only on a 2xx response", () => {
  const target = { name: "https", url: "https://api.github.com/zen" };
  assert.isTrue(evaluateHttps(target, { _tag: "Responded", status: 200 }).pass);
  assert.isFalse(
    evaluateHttps(target, { _tag: "Responded", status: 500 }).pass
  );
  assert.isFalse(
    evaluateHttps(target, { _tag: "Failed", reason: "TimeoutError" }).pass
  );
});

it("the report keeps the old probe's lines and exit codes", () => {
  const passing = formatReport("10.42.0.1", [
    { name: "a", pass: true, result: "open" },
  ]);
  assert.deepEqual(passing, {
    exitCode: 0,
    stderr: ["[egress-smoke] all checks matched expectations"],
    stdout: ["[egress-smoke] gateway=10.42.0.1", "  PASS  a  ->  open"],
  });

  const failing = formatReport("10.42.0.1", [
    { name: "a", pass: true, result: "open" },
    { name: "b", pass: false, result: "timeout" },
  ]);
  assert.deepEqual(failing, {
    exitCode: 1,
    stderr: ["[egress-smoke] 1 check(s) did not match expectations"],
    stdout: [
      "[egress-smoke] gateway=10.42.0.1",
      "  PASS  a  ->  open",
      "  FAIL  b  ->  timeout",
    ],
  });
});

it("counts every failure without changing the check order", () => {
  const report = formatReport("10.42.0.1", [
    { name: "first", pass: false, result: "open" },
    { name: "second", pass: true, result: "closed" },
    { name: "third", pass: false, result: "timeout" },
  ]);
  assert.deepEqual(report, {
    exitCode: 1,
    stderr: ["[egress-smoke] 2 check(s) did not match expectations"],
    stdout: [
      "[egress-smoke] gateway=10.42.0.1",
      "  FAIL  first  ->  open",
      "  PASS  second  ->  closed",
      "  FAIL  third  ->  timeout",
    ],
  });
});

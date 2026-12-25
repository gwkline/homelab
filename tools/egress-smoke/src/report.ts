import { Array as Arr, Schema } from "effect";

import type { Check } from "./evaluate.ts";

const ReportSchema = Schema.Struct({
  exitCode: Schema.Literals([0, 1]),
  stderr: Schema.Array(Schema.String),
  stdout: Schema.Array(Schema.String),
});

export type Report = typeof ReportSchema.Type;

// The old probe's console contract, preserved so the Job's logs and exit
// codes read the same: one line per check on stdout, the verdict on stderr.
export const formatReport = (
  gateway: string,
  checks: readonly Check[]
): Report => {
  const failures = Arr.countBy(checks, (check) => !check.pass);
  return {
    exitCode: failures > 0 ? 1 : 0,
    stderr:
      failures > 0
        ? [`[egress-smoke] ${failures} check(s) did not match expectations`]
        : ["[egress-smoke] all checks matched expectations"],
    stdout: [
      `[egress-smoke] gateway=${gateway}`,
      ...checks.map(
        (check) =>
          `  ${check.pass ? "PASS" : "FAIL"}  ${check.name}  ->  ${check.result}`
      ),
    ],
  };
};

import type { Check } from "./evaluate.ts";

export interface Report {
  readonly exitCode: 0 | 1;
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
}

// The old probe's console contract, preserved so the Job's logs and exit
// codes read the same: one line per check on stdout, the verdict on stderr.
export const formatReport = (
  gateway: string,
  checks: readonly Check[]
): Report => {
  const failures = checks.filter((check) => !check.pass);
  return {
    exitCode: failures.length > 0 ? 1 : 0,
    stderr:
      failures.length > 0
        ? [
            `[egress-smoke] ${failures.length} check(s) did not match expectations`,
          ]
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

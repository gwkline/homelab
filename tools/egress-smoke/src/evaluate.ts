import type { DnsOutcome, HttpsOutcome, TcpOutcome } from "./outcome.ts";
import type { DnsTarget, HttpsTarget, TcpTarget } from "./targets.ts";

export interface Check {
  readonly name: string;
  readonly pass: boolean;
  readonly result: string;
}

const displayTcp = (outcome: TcpOutcome): string => {
  if (outcome._tag === "Open") {
    return "open";
  }
  if (outcome._tag === "Timeout") {
    return "timeout";
  }
  return outcome.code;
};

const displayHttps = (outcome: HttpsOutcome): string =>
  outcome._tag === "Responded" ? `HTTP ${outcome.status}` : outcome.reason;

// "closed" passes on any failure mode; a successful connection fails it.
export const evaluateTcp = (target: TcpTarget, outcome: TcpOutcome): Check => {
  const open = outcome._tag === "Open";
  return {
    name: target.name,
    pass: target.expect === "open" ? open : !open,
    result: displayTcp(outcome),
  };
};

export const evaluateDns = (target: DnsTarget, outcome: DnsOutcome): Check => ({
  name: target.name,
  pass: outcome._tag === "Resolved",
  result: outcome._tag === "Resolved" ? "resolved" : outcome.code,
});

export const evaluateHttps = (
  target: HttpsTarget,
  outcome: HttpsOutcome
): Check => ({
  name: target.name,
  pass:
    outcome._tag === "Responded" &&
    outcome.status >= 200 &&
    outcome.status < 300,
  result: displayHttps(outcome),
});

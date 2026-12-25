import { planFactoryReclaimerTick } from "../src/factory-reclaimer.ts";
import type {
  FactoryReclaimerCandidate,
  FactoryReclaimerObservedCandidate,
  FactoryReclaimerObservedRepository,
} from "../src/factory-reclaimer.ts";

export const now = new Date("2026-09-05T00:00:00Z").getTime() / 1000;
export const ago = (hours: number, minutes = 0) =>
  new Date(now * 1000 - (hours * 60 + minutes) * 60_000).toISOString();
export const candidate = (
  number: number,
  labels = ["factory/failed"],
  title = `issue ${number}`
): FactoryReclaimerCandidate => ({
  isPullRequest: false,
  labels,
  number,
  title,
});
export const success = <A>(value: A) => ({ _tag: "success" as const, value });
export const observed = (
  value: FactoryReclaimerCandidate,
  {
    openPullRequest = false,
    comments = [],
  }: { openPullRequest?: boolean; comments?: readonly string[] } = {}
): FactoryReclaimerObservedCandidate => ({
  candidate: value,
  comments: success(comments),
  openPullRequest: success(openPullRequest),
});
export const marker = (number: number, timestamp: string) =>
  `<!-- factory:run:${number}:${timestamp} -->`;
export const plan = (
  repositories: readonly FactoryReclaimerObservedRepository[],
  { maxAttempts = 4, cooldownHours = 24, nowEpochSeconds = now } = {}
) =>
  planFactoryReclaimerTick({
    cooldownHours,
    maxAttempts,
    nowEpochSeconds,
    repositories,
  });

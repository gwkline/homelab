const labels = new Map([
  ["BackOff", "Retry delayed"],
  ["NodeNotReady", "Machine isn’t ready"],
  ["ImagePullBackOff", "Image download delayed"],
  ["BackoffLimitExceeded", "Retry limit reached"],
  ["SawActiveJob", "Run in progress"],
]);
export const reasonLabel = (reason: string) => labels.get(reason) ?? reason;

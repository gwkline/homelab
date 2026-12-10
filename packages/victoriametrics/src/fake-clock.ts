// The fake's own clock: the wall clock, pinnable by the screenshot
// archive through CONSOLE_SHOTS_NOW so the generated series and their
// axis labels are the same bytes on every regeneration. The pin is
// the archive's; nothing else sets it, and production never does.
// A fixture stamps its instant queries from the wall clock — and the
// screenshot archive pins that clock through CONSOLE_SHOTS_NOW, so
// the generated series and their axis labels are the same bytes on
// every regeneration. The pin is the archive's; nothing else sets it.
export const nowSeconds = (): number => {
  // slop: the archive's pin, the fake's own dev-only clock
  const pinned = process.env.CONSOLE_SHOTS_NOW;
  if (pinned !== undefined) {
    return Math.floor(new Date(pinned).getTime() / 1000);
  }
  // slop: the fake's own dev-only wall clock
  return Math.floor(Date.now() / 1000);
};

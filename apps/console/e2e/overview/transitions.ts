import type { Page } from "playwright/test";

// A width or a contrast ratio read while a CSS transition is still running is
// an in-between value, so a reading waits for the running ones to end.
export const transitionsSettled = (page: Page) =>
  page.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished)
    );
  });

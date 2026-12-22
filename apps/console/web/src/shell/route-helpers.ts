import type { AppRoute } from "../registry/routes.ts";

export const isPodRoute = (route: AppRoute): boolean =>
  route._tag === "Pods" || route._tag === "Pod";

export const isReferenceRoute = (route: AppRoute) =>
  route._tag === "Ask" ||
  route._tag === "Events" ||
  route._tag === "Knowledge" ||
  route._tag === "Logs";

export const focusPaletteInput = () =>
  globalThis.requestAnimationFrame(() => {
    globalThis.document
      .querySelector<HTMLInputElement>(".palette-input")
      ?.focus();
  });

export const afterScheduledFocus =
  <M>(scheduleFocus: () => void, message: () => M): (() => M) =>
  () => {
    scheduleFocus();
    return message();
  };

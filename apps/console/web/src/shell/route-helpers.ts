import type { AppRoute } from "../registry/routes.ts";

export const isPodRoute = (route: AppRoute): boolean =>
  route._tag === "Pods" || route._tag === "Pod";

export const referencePages = {
  Ask: "ask",
  Events: "events",
  Knowledge: "knowledge",
  Logs: "logs",
  Models: "models",
} as const;

export type ReferenceRoute = Extract<
  AppRoute,
  { _tag: keyof typeof referencePages }
>;

export const isReferenceRoute = (route: AppRoute): route is ReferenceRoute =>
  Object.hasOwn(referencePages, route._tag);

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

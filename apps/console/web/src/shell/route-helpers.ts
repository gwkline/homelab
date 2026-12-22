import type { AppRoute } from "../registry/routes.ts";

export const isPodRoute = (route: AppRoute): boolean =>
  route._tag === "Pods" || route._tag === "Pod";

export const standalonePages = {
  Ask: "ask",
  Events: "events",
  Hermes: "hermes",
  Knowledge: "knowledge",
  Logs: "logs",
  Models: "models",
  T3Code: "t3code",
} as const;

export type StandaloneRoute = Extract<
  AppRoute,
  { _tag: keyof typeof standalonePages }
>;

export const isStandaloneRoute = (route: AppRoute): route is StandaloneRoute =>
  Object.hasOwn(standalonePages, route._tag);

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

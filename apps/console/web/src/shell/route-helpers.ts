import type { AppRoute } from "../registry/routes.ts";

export const isPodRoute = (route: AppRoute): boolean =>
  route._tag === "Pods" || route._tag === "Pod";

export const isStandaloneRoute = (route: AppRoute) =>
  route._tag === "Ask" ||
  route._tag === "Events" ||
  route._tag === "Hermes" ||
  route._tag === "Knowledge" ||
  route._tag === "Logs" ||
  route._tag === "T3Code";

export type StandaloneRoute = Extract<
  AppRoute,
  { _tag: "Ask" | "Events" | "Hermes" | "Knowledge" | "Logs" | "T3Code" }
>;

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

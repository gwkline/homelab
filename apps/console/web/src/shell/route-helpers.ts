import type { AppRoute } from "../registry/routes.ts";

export const isPodRoute = (route: AppRoute): boolean =>
  route._tag === "Pods" || route._tag === "Pod";

export const standalonePages = {
  Board: "board",
  Events: "activity",
  Executor: "executor",
  Gallery: "gallery",
  Hermes: "apps",
  Issues: "issues",
  Knowledge: "knowledge",
  Logs: "activity",
  Machines: "list",
  Personal: "personal",
  PersonalTasks: "personalTasks",
  PersonalTracker: "personalTracker",
  Photos: "photos",
  Storage: "storage",
  T3Code: "apps",
  Training: "training",
  Uptime: "uptime",
  Workloads: "apps",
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

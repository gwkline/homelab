import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { PanelLinks } from "../shell/panel-links.ts";

const sections = [
  ["Personal", "Desk"],
  ["PersonalTasks", "Tasks"],
  ["PersonalTracker", "Tracker"],
] as const;
type Section = (typeof sections)[number][0];

export const PersonalSections = <M>(h: Html.H<M>, current: Section) =>
  PanelLinks(
    h,
    "Personal sections",
    sections.map(([section, label]) => ({
      href: AppRoute[section].href(),
      label,
      selected: section === current,
    }))
  );

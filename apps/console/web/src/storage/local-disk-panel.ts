import { Schema } from "effect";
import { Html } from "effect/ui/html";

const Def = Html.component({
  message: Schema.Struct({}),
  model: Schema.Struct({}),
  name: "LocalDiskPanel",
  props: Schema.Struct({}),
});

const Panel = Def.make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.section
      .class("storage-local-disk")
      .children(
        h.h2.children("Filesystem and directory usage"),
        h.p
          .attrs({ role: "status" })
          .children(
            "Unconfigured · no host paths scanned. Physical SSD attribution is unsupported. Enabling requires reviewed roots, mount boundaries, bounded scans, and safe Git object handling."
          )
      ),
});

export const LocalDiskPanelLive = Panel;

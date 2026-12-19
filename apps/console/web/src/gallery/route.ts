// The gallery's own frame (DS-00): a dev-only route that renders
// every primitive in every state, in both themes — it is what the
// vision reviewer screenshots before any page task starts. The
// theme rides the shell's own toggle, so both themes are one click
// apart on the same page. Each primitive task adds one file beside
// this one; the registry composes them here and nowhere else.
import { PageHeader } from "@homelab/design/PageHeader";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AccessibilityGallery } from "./accessibility.ts";
import { BarListGallery } from "./barlist.ts";
import { ButtonGallery } from "./button.ts";
import { CapacityBarGallery } from "./capacitybar.ts";
import { CheckboxGallery } from "./checkbox.ts";
import { CodeBlockGallery } from "./codeblock.ts";
import { CommandPaletteGallery } from "./commandpalette.ts";
import { CopyButtonGallery } from "./copybutton.ts";
import { DataPrimitivesGallery } from "./data-primitives.ts";
import { DataTableColumnGallery } from "./datatable-column.ts";
import { DataTableCoreGallery } from "./datatable-core.ts";
import { DataTableFilterGallery } from "./datatable-filter.ts";
import { DataTableNarrowGallery } from "./datatable-narrow.ts";
import { DataTableRowGallery } from "./datatable-row.ts";
import { DataTableUrlGallery } from "./datatable-url.ts";
import { DialogGallery } from "./dialog.ts";
import { DrawerGallery } from "./drawer.ts";
import { EmptyStateGallery } from "./emptystate.ts";
import { FreshnessGallery } from "./freshness.ts";
import { IconButtonGallery } from "./iconbutton.ts";
import { InlineAlertGallery } from "./inlinealert.ts";
import { KeyboardGallery } from "./keyboard.ts";
import { KeyValueGridGallery } from "./keyvaluegrid.ts";
import { LogViewerGallery } from "./logviewer.ts";
import { MeterGallery } from "./meter.ts";
import { PageLayoutGallery } from "./page-layout.ts";
import { PageHeaderGallery } from "./pageheader.ts";
import { PanelGallery } from "./panel.ts";
import { SelectGallery } from "./select.ts";
import { SkeletonGallery } from "./skeleton.ts";
import { SparklineGallery } from "./sparkline.ts";
import { StackedAreaChartGallery } from "./stackedareachart.ts";
import { StatTileGallery } from "./stattile.ts";
import { StatusGallery } from "./status.ts";
import { StatusBadgeGallery } from "./statusbadge.ts";
import { TabsGallery } from "./tabs.ts";
import { TextGallery } from "./text.ts";
import { TextFieldGallery } from "./textfield.ts";
import { ThemeGallery } from "./theme.ts";
import { TimelineGallery } from "./timeline.ts";
import { TimeRangePickerGallery } from "./timerangepicker.ts";
import { TimeSeriesChartGallery } from "./timeserieschart.ts";
import { ToastGallery } from "./toast.ts";
import { TopologyGallery } from "./topology.ts";

export const GalleryMessage = UiSchema.TaggedEnum({
  DrawerClosed: {},
  DrawerOpened: {},
});

// One gallery section: a title and what the primitive renders. Every
// entry is a plain view fragment over the caller's h, so the gallery
// is pure rendering — no queries, no scenario wiring of its own.
export const GalleryDef = Html.component({
  // The one interactive piece: the DataTable core's own demo sorts,
  // activates rows and flips density, so it rides as a bound child
  // rather than a stateless fragment like every other entry.
  children: () => ({
    commandPalette: Component.child(CommandPaletteGallery, {}),
    dataPrimitives: Component.child(DataPrimitivesGallery, {}),
    dataTableColumn: Component.child(DataTableColumnGallery, {}),
    dataTableCore: Component.child(DataTableCoreGallery, {}),
    dataTableFilter: Component.child(DataTableFilterGallery, {}),
    dataTableRow: Component.child(DataTableRowGallery, {}),
    layouts: Component.child(PageLayoutGallery, {}),
    stackedAreaChart: Component.child(StackedAreaChartGallery, {}),
    timeSeriesChart: Component.child(TimeSeriesChartGallery, {}),
  }),
  message: GalleryMessage,
  model: Schema.Struct({ drawerOpen: Schema.Boolean }),
  name: "Gallery",
});

export const GalleryLive = GalleryDef.make({
  init: () => ({ drawerOpen: false }),
  update: {
    DrawerClosed: ($) => $.evolve({ drawerOpen: false }),
    DrawerOpened: ($) => $.evolve({ drawerOpen: true }),
  },
  view: (h, model) =>
    h.section
      .attrs({ "aria-label": "Design gallery" })
      .class("page")
      .children(
        PageHeader(h, { title: "Design gallery" }),
        h.p
          .class("muted")
          .children(
            "Every primitive in every state; the theme switch above flips the whole page."
          ),
        h.children.layouts(),
        TextGallery(h),
        AccessibilityGallery(h),
        StatusGallery(h),
        ButtonGallery(h),
        CheckboxGallery(h),
        CodeBlockGallery(h),
        CopyButtonGallery(h),
        IconButtonGallery(h),
        StatusBadgeGallery(h),
        PanelGallery(h),
        PageHeaderGallery(h),
        MeterGallery(h),
        LogViewerGallery(h),
        BarListGallery(h),
        SparklineGallery(h),
        h.children.stackedAreaChart(),
        StatTileGallery(h),
        SkeletonGallery(h),
        TextFieldGallery(h),
        ThemeGallery(h),
        TimeRangePickerGallery(h),
        SelectGallery(h),
        TabsGallery(h),
        FreshnessGallery(h),
        EmptyStateGallery(h),
        CapacityBarGallery(h),
        ToastGallery(h),
        TopologyGallery(h),
        DialogGallery(h),
        InlineAlertGallery(h),
        KeyValueGridGallery(h),
        KeyboardGallery(h),
        TimelineGallery(h),
        DataTableUrlGallery(h),
        DataTableNarrowGallery(h),
        DrawerGallery(h, {
          onClose: () => GalleryMessage.DrawerClosed(),
          onOpen: () => GalleryMessage.DrawerOpened(),
          open: model.drawerOpen,
        }),
        h.children.commandPalette(),
        h.children.dataTableColumn(),
        h.children.dataTableCore(),
        h.children.dataTableFilter(),
        h.children.dataPrimitives(),
        h.children.dataTableRow(),
        h.children.timeSeriesChart()
      ),
});

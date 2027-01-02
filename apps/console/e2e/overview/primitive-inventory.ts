// Keep this inventory beside the browser audit: adding a design package
// export requires deciding whether it is visual and, when it is, pointing
// to the Gallery section that demonstrates it.
export interface PrimitiveInventoryEntry {
  readonly exportPath: string;
  readonly gallerySection: string | null;
  readonly kind: "visual" | "helper" | "missing-example" | "stylesheet";
}

export const primitiveInventory: readonly PrimitiveInventoryEntry[] = [
  {
    exportPath: "./Accessibility",
    gallerySection: "Accessibility",
    kind: "visual",
  },
  { exportPath: "./BarList", gallerySection: "BarList", kind: "visual" },
  { exportPath: "./Button", gallerySection: "Button", kind: "visual" },
  {
    exportPath: "./CapacityBar",
    gallerySection: "Capacity bar",
    kind: "visual",
  },
  {
    exportPath: "./Checkbox",
    gallerySection: "Checkbox and Switch",
    kind: "visual",
  },
  {
    exportPath: "./CollectionToolbar",
    gallerySection: "Page layouts",
    kind: "visual",
  },
  { exportPath: "./CodeBlock", gallerySection: "CodeBlock", kind: "visual" },
  {
    exportPath: "./CommandPalette",
    gallerySection: "CommandPalette",
    kind: "visual",
  },
  { exportPath: "./CopyButton", gallerySection: "CopyButton", kind: "visual" },
  {
    exportPath: "./DataTable",
    gallerySection: "DataTable core",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/Column",
    gallerySection: "DataTable column visibility and ordering",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/Filter",
    gallerySection: "DataTable filter bar",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/Narrow",
    gallerySection: "DataTable narrow layout",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/Row",
    gallerySection: "DataTable row selection",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/SavedFilters",
    gallerySection: "SavedFilters",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/States",
    gallerySection: "DataTable states",
    kind: "visual",
  },
  {
    exportPath: "./DataTable/Url",
    gallerySection: "DataTable URL state",
    kind: "visual",
  },
  {
    exportPath: "./Dialog",
    gallerySection: "Dialog and ConfirmDialog",
    kind: "visual",
  },
  { exportPath: "./Drawer", gallerySection: "Drawer", kind: "visual" },
  { exportPath: "./EmptyState", gallerySection: "EmptyState", kind: "visual" },
  { exportPath: "./Freshness", gallerySection: "Freshness", kind: "visual" },
  { exportPath: "./Icon", gallerySection: null, kind: "helper" },
  { exportPath: "./IconButton", gallerySection: "IconButton", kind: "visual" },
  {
    exportPath: "./InlineAlert",
    gallerySection: "InlineAlert and Banner",
    kind: "visual",
  },
  {
    exportPath: "./KeyValueGrid",
    gallerySection: "KeyValueGrid",
    kind: "visual",
  },
  {
    exportPath: "./Keyboard",
    gallerySection: "Keyboard shortcuts",
    kind: "visual",
  },
  {
    exportPath: "./Keyboard/Help",
    gallerySection: "Keyboard shortcuts",
    kind: "visual",
  },
  { exportPath: "./LineChart", gallerySection: "LineChart", kind: "visual" },
  { exportPath: "./LogViewer", gallerySection: "LogViewer", kind: "visual" },
  { exportPath: "./Menu", gallerySection: "Select and Menu", kind: "visual" },
  { exportPath: "./Meter", gallerySection: "Meter", kind: "visual" },
  { exportPath: "./Page", gallerySection: null, kind: "helper" },
  { exportPath: "./PageHeader", gallerySection: "PageHeader", kind: "visual" },
  {
    exportPath: "./PageLayout",
    gallerySection: "Page layouts",
    kind: "visual",
  },
  {
    exportPath: "./ResultSummary",
    gallerySection: "ResultSummary",
    kind: "visual",
  },
  { exportPath: "./Panel", gallerySection: "Panel", kind: "visual" },
  { exportPath: "./Select", gallerySection: "Select and Menu", kind: "visual" },
  { exportPath: "./Skeleton", gallerySection: "Skeleton", kind: "visual" },
  { exportPath: "./Sparkline", gallerySection: "Sparkline", kind: "visual" },
  {
    exportPath: "./StackedAreaChart",
    gallerySection: "StackedAreaChart",
    kind: "visual",
  },
  { exportPath: "./StatTile", gallerySection: "StatTile", kind: "visual" },
  { exportPath: "./Status", gallerySection: "Status badge", kind: "visual" },
  { exportPath: "./Tabs", gallerySection: "Tabs", kind: "visual" },
  { exportPath: "./Text", gallerySection: "Text", kind: "visual" },
  { exportPath: "./TextField", gallerySection: "TextField", kind: "visual" },
  { exportPath: "./Theme", gallerySection: "Theme", kind: "visual" },
  {
    exportPath: "./TimeRangePicker",
    gallerySection: "TimeRangePicker",
    kind: "visual",
  },
  {
    exportPath: "./TimeSeriesChart",
    gallerySection: "TimeSeriesChart",
    kind: "visual",
  },
  {
    exportPath: "./Timeline",
    gallerySection: "Timeline and EventList",
    kind: "visual",
  },
  { exportPath: "./Toast", gallerySection: "Toast", kind: "visual" },
  { exportPath: "./Topology", gallerySection: "Topology", kind: "visual" },
  { exportPath: "./base.css", gallerySection: null, kind: "stylesheet" },
  { exportPath: "./fonts.css", gallerySection: null, kind: "stylesheet" },
  { exportPath: "./skeleton.css", gallerySection: null, kind: "stylesheet" },
  {
    exportPath: "./timeserieschart.css",
    gallerySection: null,
    kind: "stylesheet",
  },
  { exportPath: "./tokens.css", gallerySection: null, kind: "stylesheet" },
];

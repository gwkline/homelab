// The Panel family lives in ./panel; this stays the package's entry so
// every existing import of @homelab/design/Panel keeps resolving.
export {
  Card,
  Panel,
  PanelBody,
  PanelHeader,
  PanelTitle,
  SectionHeader,
} from "./panel/index.ts";
export type {
  CardOptions,
  PanelOptions,
  SectionHeaderOptions,
} from "./panel/index.ts";

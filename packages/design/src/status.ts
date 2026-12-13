// The status vocabulary and both renderings now live in statusbadge/. This
// path stays as the import the shell and the old gallery already use.
export {
  Status,
  StatusBadge,
  StatusDot,
  StatusKind,
  statusKinds,
} from "./statusbadge/index.ts";

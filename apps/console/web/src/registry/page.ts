// The registry's shapes: what a page module exports so the shell can
// compose the whole app from one index. A page owns its route piece,
// its nav entry (detail routes have none — they are reached, not
// listed), and its component; the index is the only place that knows
// all of them, and the shell only reads what this module exports.
import type { IconName } from "@homelab/design/Icon";

// The least a nav entry's predicate needs: the current route's tag.
// Structural on purpose — a leaf module cannot import the union
// without creating a cycle, and a nav entry never reads params.
interface RouteTag {
  readonly _tag: string;
}

// One sidebar entry. Groups keep the nav scannable as slices land;
// display order comes from the index, never from the modules.
export interface NavEntry {
  readonly active: (route: RouteTag) => boolean;
  readonly group: string;
  readonly href: () => string;
  readonly icon: IconName;
  readonly label: string;
}

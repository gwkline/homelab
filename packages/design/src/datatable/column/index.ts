// A column control beside a DataTable: the page hands in the columns in
// their current order and visibility, and each change leaves as the
// page's own typed message. Order, visibility and the per-table memory
// live in the page's model, keyed by the page's own stable table key —
// this file only renders that model and names the two moves a user can
// make, so a second table on the page never shares the first one's
// remembered columns.
import type { Html } from "effect/ui/html";

import { Menu } from "../../select/index.ts";
import type { MenuAction } from "../../select/index.ts";

export type DataTableColumnDirection = "up" | "down";

// One column as the page currently holds it: the key the table sorts and
// identifies rows by, the word the control and header show, and whether
// the page is passing the column to the table now.
export interface DataTableColumnState<K extends string> {
  readonly key: K;
  readonly label: string;
  readonly visible: boolean;
}

// The move a pick reports: which column and which way, so the page can
// reorder its own array without the control ever holding the order.
export interface DataTableColumnMove<K extends string> {
  readonly direction: DataTableColumnDirection;
  readonly key: K;
}

export interface DataTableColumnControlOptions<M, K extends string> {
  readonly columns: readonly DataTableColumnState<K>[];
  // Gallery specimens start open so a screenshot shows the state the
  // model already holds; a page leaves it closed to the user's press.
  readonly defaultOpen?: boolean | undefined;
  // The identity column: hiding it would leave the table without a key
  // for its rows, so its toggle is disabled and says why.
  readonly keyColumn: K;
  readonly label?: string | undefined;
  readonly onMoveColumn: (move: DataTableColumnMove<K>) => M;
  readonly onToggleColumn: (key: K) => M;
  // The page's stable key for this table. It keys this control's own
  // Menu instance so two tables never share one picker's open state;
  // the page uses the same key for its persistence, never this file.
  readonly table: string;
}

// The Menu's values are opaque tokens: a key may contain any character,
// so the handler is looked up rather than parsed back out of the value.
const valueOf = (kind: string, key: string): string => `${kind}\u0000${key}`;

// The column picker: a Menu of actions, because the landed Menu already
// owns the popup mechanics, focus and keyboard contract — a hand-rolled
// popup would fork them. Each column offers a visibility toggle and the
// two moves its position allows; the page turns the pick into its model.
export const DataTableColumnControl = <M, K extends string>(
  h: Html.H<M>,
  options: DataTableColumnControlOptions<M, K>
) => {
  const handlers = new Map<string, () => M>();
  const items: MenuAction[] = [];
  const action = (item: MenuAction, make: () => M) => {
    items.push(item);
    handlers.set(item.value, make);
  };

  for (const [index, column] of options.columns.entries()) {
    const toggle = valueOf("toggle", column.key);
    action(
      column.key === options.keyColumn
        ? {
            disabled: true,
            label: `Hide ${column.label} — key column, cannot be hidden`,
            value: toggle,
          }
        : {
            label: column.visible
              ? `Hide ${column.label}`
              : `Show ${column.label}`,
            value: toggle,
          },
      () => options.onToggleColumn(column.key)
    );

    const up = valueOf("up", column.key);
    action(
      { disabled: index === 0, label: `Move ${column.label} up`, value: up },
      () => options.onMoveColumn({ direction: "up", key: column.key })
    );

    const down = valueOf("down", column.key);
    action(
      {
        disabled: index === options.columns.length - 1,
        label: `Move ${column.label} down`,
        value: down,
      },
      () => options.onMoveColumn({ direction: "down", key: column.key })
    );
  }

  return h.div.class("datatable-column").children(
    Menu(h, {
      key: options.table,
      onEmit: {
        Picked: ({ action: picked }) => handlers.get(picked)?.(),
      },
      props: {
        ...(options.defaultOpen === undefined
          ? {}
          : { defaultOpen: options.defaultOpen }),
        items,
        label: options.label ?? "Columns",
      },
    })
  );
};

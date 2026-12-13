// The KeyValueGrid primitive: a facts grid with real description-list
// semantics, so a screen reader reads each term with its value instead of
// hearing two unrelated strings. The caller supplies the column count and
// the facts; an absent value is marked with the repo's own dash rather than
// an invented zero, and a value that is too long ellipsizes while its full
// text stays in the DOM for the accessible name and the clipboard. A
// copyable value composes the landed CopyableValue pair instead of
// hand-rolling a second clipboard path.
import type { Html } from "effect/ui/html";

import { CopyableValue } from "../copybutton/index.ts";

// The mark the repo already uses for "this source does not know".
const ABSENT = "—";

export interface KeyValueFact {
  // A copyable fact composes the CopyButton pair; its accessible name is
  // "Copy <copyLabel>" and defaults to the term, which is what the value is.
  readonly copyLabel?: string | undefined;
  readonly copyable?: boolean | undefined;
  readonly term: string;
  // Undefined or blank means the source has no value: the grid says so
  // instead of rendering a zero or an empty cell.
  readonly value?: string | undefined;
}

export interface KeyValueGridOptions {
  // A positive count of term/value columns. One is the plain list.
  readonly columns?: number | undefined;
  readonly facts: readonly KeyValueFact[];
  readonly label?: string | undefined;
}

const term = <M>(h: Html.H<M>, fact: KeyValueFact) =>
  h.dt.class("keyvaluegrid-term").children(fact.term);

const value = <M>(h: Html.H<M>, fact: KeyValueFact) => {
  const text = fact.value;
  if (text === undefined || text === "") {
    return h.dd
      .class("keyvaluegrid-value")
      .children(h.span.class("keyvaluegrid-absent").children(ABSENT));
  }
  // The absent branch above narrows text to a real string; the copy path
  // and the plain path share the same dd so the grid keeps one rhythm.
  return h.dd.class("keyvaluegrid-value").children(
    fact.copyable === true
      ? CopyableValue(h, {
          key: fact.term,
          props: {
            iconOnly: true,
            label: fact.copyLabel ?? fact.term,
            value: text,
          },
        })
      : h.span
          .attrs({ title: text })
          .class("keyvaluegrid-value-text")
          .children(text)
  );
};

export const KeyValueGrid = <M>(h: Html.H<M>, options: KeyValueGridOptions) => {
  const columns = options.columns ?? 1;
  return h.dl
    .attrs({
      "aria-label": options.label,
      style: `--keyvaluegrid-columns:${columns}`,
    })
    .class("keyvaluegrid")
    .children(options.facts.flatMap((fact) => [term(h, fact), value(h, fact)]));
};

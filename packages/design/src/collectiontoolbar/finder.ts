import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

// The controls own validation and URL updates. The finder only indexes
// their current labels and choices, so a live namespace list never needs
// a second copy in the page model.
const controlsOf = (root: HTMLElement) =>
  root.querySelectorAll<
    HTMLInputElement | HTMLButtonElement | HTMLSelectElement
  >("[data-filter]");

const describe = (control: HTMLElement) =>
  control.getAttribute("aria-label") ??
  control.closest("label")?.querySelector("span")?.textContent ??
  control.dataset.filter ??
  "";

const choices = (root: HTMLElement, term: string) => {
  const matches: { label: string; pick: () => void }[] = [];
  const properties = new Set<string>();
  const match = (value: string) => value.toLowerCase().includes(term);
  for (const control of controlsOf(root)) {
    if (control.disabled) {
      continue;
    }
    const property = describe(control);
    const field = control.dataset.filter;
    if (!properties.has(property) && (match(property) || match(field ?? ""))) {
      properties.add(property);
      matches.push({ label: property, pick: () => control.focus() });
    }
    if (term && control instanceof HTMLSelectElement) {
      for (const option of control.options) {
        if (
          !option.matches(":disabled") &&
          option.value &&
          match(`${property} ${option.label}`)
        ) {
          matches.push({
            label: `${property} · ${option.label}`,
            pick: () => {
              control.focus();
              control.value = option.value;
              control.dispatchEvent(new Event("change", { bubbles: true }));
            },
          });
        }
      }
    } else if (
      term &&
      control instanceof HTMLButtonElement &&
      match(control.textContent)
    ) {
      matches.push({ label: control.textContent, pick: () => control.click() });
    }
  }
  return matches;
};

const bindResultKeys = (input: HTMLInputElement, hits: HTMLElement) => {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      hits.querySelector("button")?.click();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const result = hits.querySelector<HTMLButtonElement>(
        event.key === "ArrowDown" ? "button:first-child" : "button:last-child"
      );
      if (result) {
        event.preventDefault();
        result.focus();
      }
    }
  });
  hits.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown"
          ? event.target.nextElementSibling
          : event.target.previousElementSibling;
      (next instanceof HTMLButtonElement ? next : input).focus();
    }
  });
};

const bindChipEditors = (
  root: HTMLElement,
  edit: (chip: HTMLElement) => void
) => {
  root.addEventListener("click", (event) => {
    const chip =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-edit]")
        : null;
    if (!chip) {
      return;
    }
    const id = chip.dataset.edit;
    if (id === "search" || id === "filter") {
      root.querySelector<HTMLInputElement>(".search-field input")?.select();
      return;
    }
    edit(chip);
  });
};

const bindDismissal = (
  root: HTMLElement,
  disclosure: HTMLDetailsElement,
  signal: AbortSignal,
  returnTo: (panel: HTMLDetailsElement) => HTMLElement | null
) => {
  let pointerInDisclosure = false;
  root.ownerDocument.addEventListener(
    "pointerdown",
    ({ target }) => {
      pointerInDisclosure =
        target instanceof Node && disclosure.contains(target);
      if (
        disclosure.open &&
        target instanceof Element &&
        !pointerInDisclosure &&
        !root.contains(target.closest("[data-edit]"))
      ) {
        disclosure.open = false;
      }
    },
    { signal }
  );
  const clearPointer = () => {
    pointerInDisclosure = false;
  };
  root.ownerDocument.addEventListener("pointerup", clearPointer, { signal });
  root.ownerDocument.addEventListener("pointercancel", clearPointer, {
    signal,
  });
  disclosure.addEventListener(
    "focusout",
    ({ relatedTarget }) => {
      if (
        disclosure.open &&
        !pointerInDisclosure &&
        relatedTarget instanceof Node &&
        !disclosure.contains(relatedTarget)
      ) {
        disclosure.open = false;
      }
    },
    { signal }
  );
  root.addEventListener("keydown", (event) => {
    const panel =
      event.target instanceof Element ? event.target.closest("details") : null;
    if (event.key === "Escape" && panel?.open) {
      event.preventDefault();
      panel.open = false;
      returnTo(panel)?.focus();
    }
  });
};

const bindFinder = (root: HTMLElement, signal: AbortSignal) => {
  const input = root.querySelector<HTMLInputElement>(".filter-finder");
  const hits = root.querySelector<HTMLElement>(".filter-hits");
  const disclosure =
    root.querySelector<HTMLDetailsElement>(".filter-disclosure");
  let editTrigger: HTMLElement | null = null;
  bindChipEditors(root, (chip) => {
    if (!(input && disclosure)) {
      return;
    }
    disclosure.open = true;
    const controls = [...controlsOf(root)].filter(
      (control) => control.dataset.filter === chip.dataset.edit
    );
    const target =
      controls.find(
        (control) => control.getAttribute("aria-pressed") === "true"
      ) ?? controls[0];
    editTrigger = chip;
    (target ?? input).focus();
  });
  if (!(input && hits && disclosure)) {
    return;
  }
  const reset = () => {
    input.value = "";
    hits.replaceChildren();
  };
  const render = () => {
    const term = input.value.trim().toLowerCase();
    hits.replaceChildren();
    const results = choices(root, term);
    if (results.length === 0) {
      hits.textContent = term
        ? "No matching filters or values"
        : "No filters available";
    }
    for (const result of results) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = result.label;
      button.addEventListener("click", () => {
        reset();
        result.pick();
      });
      hits.append(button);
    }
  };
  input.addEventListener("input", render);
  bindResultKeys(input, hits);
  const trigger = disclosure.querySelector("summary");
  disclosure.addEventListener("toggle", () => {
    if (disclosure.open) {
      render();
      if (document.activeElement === trigger) {
        input.focus();
      }
    } else {
      reset();
      editTrigger = null;
    }
  });
  bindDismissal(root, disclosure, signal, (panel) =>
    panel === disclosure && editTrigger?.isConnected
      ? editTrigger
      : panel.querySelector("summary")
  );
};

export const FilterFinder = Mount.make(
  "FilterFinder",
  {},
  (root: HTMLElement) =>
    Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (controller) => Effect.sync(() => controller.abort())
    ).pipe(
      Effect.tap((controller) =>
        Effect.sync(() => bindFinder(root, controller.signal))
      ),
      Effect.as(Component.noop)
    )
);

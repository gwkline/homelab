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
  for (const control of controlsOf(root)) {
    const property = describe(control);
    const field = control.dataset.filter;
    const match = (value: string) => value.toLowerCase().includes(term);
    if (!properties.has(property) && (match(property) || match(field ?? ""))) {
      properties.add(property);
      matches.push({ label: property, pick: () => control.focus() });
    }
    if (control instanceof HTMLSelectElement) {
      for (const option of control.options) {
        if (!option.disabled && option.value && match(option.label)) {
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

const bindFinder = (root: HTMLElement) => {
  const input = root.querySelector<HTMLInputElement>(".filter-finder");
  const hits = root.querySelector<HTMLElement>(".filter-hits");
  const disclosure =
    root.querySelector<HTMLDetailsElement>(".filter-disclosure");
  if (!(input && hits && disclosure)) {
    return;
  }
  const reset = () => {
    input.value = "";
    hits.replaceChildren();
  };
  input.addEventListener("input", () => {
    const term = input.value.trim().toLowerCase();
    hits.replaceChildren();
    if (!term) {
      return;
    }
    const results = choices(root, term);
    if (results.length === 0) {
      hits.textContent = "No matching filters or values";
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
  });
  bindResultKeys(input, hits);
  disclosure.addEventListener("toggle", () => {
    if (
      disclosure.open &&
      document.activeElement === disclosure.querySelector("summary")
    ) {
      input.focus();
    } else if (!disclosure.open) {
      reset();
    }
  });
  root.addEventListener("keydown", (event) => {
    const panel =
      event.target instanceof Element ? event.target.closest("details") : null;
    if (event.key === "Escape" && panel?.open) {
      event.preventDefault();
      panel.open = false;
      panel.querySelector("summary")?.focus();
    }
  });
};

export const FilterFinder = Mount.make(
  "FilterFinder",
  {},
  (root: HTMLElement) =>
    Effect.sync(() => {
      bindFinder(root);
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
        const disclosure =
          root.querySelector<HTMLDetailsElement>(".filter-disclosure");
        if (disclosure) {
          disclosure.open = true;
        }
        const controls = [...controlsOf(root)].filter(
          (control) => control.dataset.filter === id
        );
        const target =
          controls.find(
            (control) => control.getAttribute("aria-pressed") === "true"
          ) ?? controls[0];
        target?.focus();
      });
    }).pipe(Effect.as(Component.noop))
);

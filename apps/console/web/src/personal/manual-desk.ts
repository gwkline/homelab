import "@homelab/design/tokens.css";
import { admitPersonalSource } from "@homelab/domain/personal-scope";

import "./manual-desk.css";

const byId = (id: string): HTMLElement => {
  const element = document.querySelector(`#${id}`);
  if (!element) {
    // slop: this browser boundary requires its static document contract
    throw new Error("Personal desk element missing");
  }
  // slop: static HTML element has the required type
  return element as HTMLElement;
};

const access = byId("access");
const desk = byId("desk");
// slop: static document form
const form = byId("item-form") as HTMLFormElement;
const items = byId("items");
const empty = byId("empty");
// slop: static labeled form controls
const field = (id: string) => byId(id) as HTMLInputElement | HTMLSelectElement;

// The server validates the owner before we enable the memory-only form.
// slop: browser adapter handles a failed same-origin request
try {
  // slop: this static browser adapter only checks its own origin
  const response = await fetch("/api/personal-desk/access", {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  });
  if (response.status === 403) {
    access.textContent =
      "Not available. This desk is disabled or you are not its owner.";
  } else if (
    !response.ok ||
    !(response.headers.get("content-type") ?? "").includes("application/json")
  ) {
    access.textContent =
      "Access check unavailable. No personal items were loaded.";
  } else {
    const result: unknown = await response.json();
    if (
      typeof result !== "object" ||
      result === null ||
      !("state" in result) ||
      admitPersonalSource(result.state) === null
    ) {
      access.textContent =
        "Access check unavailable. No personal items were loaded.";
    } else {
      access.textContent =
        "Private manual preview · not connected to any sources";
      desk.hidden = false;
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const title = field("title").value.trim();
        const kind = field("kind").value;
        const status = field("status").value;
        const due = field("due").value;
        if (
          !title ||
          title.length > 160 ||
          !["Decision", "Commitment", "Deadline", "Delegated"].includes(kind) ||
          !["Open", "Waiting", "Done"].includes(status)
        ) {
          return;
        }
        const item = document.createElement("li");
        const heading = document.createElement("strong");
        const detail = document.createElement("span");
        heading.textContent = title;
        detail.textContent = `${kind} · ${status}${due ? ` · Due ${due}` : ""}`;
        item.append(heading, detail);
        items.append(item);
        empty.hidden = true;
        form.reset();
        field("title").focus();
      });
    }
  }
} catch {
  access.textContent =
    "Access check unavailable. No personal items were loaded.";
}

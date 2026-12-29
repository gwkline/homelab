import { it } from "@effect/vitest";
import { Effect, Option, Result } from "effect";
import { Locator, TestHost } from "effect/ui/testing";
import { afterAll, beforeAll, expect, vi } from "vitest";

import { PersonalNav } from "../web/src/personal/personal-route.ts";
import {
  runTaskOperation,
  taskMutations,
} from "../web/src/personal/tasks-client.ts";
import { PersonalTasksPage } from "../web/src/personal/tasks-page.ts";
import { PersonalTrackerPage } from "../web/src/personal/tracker-page.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import {
  isStandaloneRoute,
  standalonePages,
} from "../web/src/shell/route-helpers.ts";
import { enabled, other } from "./support/personal-app.ts";
import { withPersonal } from "./support/personal-pages.ts";

beforeAll(() =>
  vi.stubGlobal("location", new URL("https://console.example.test/personal"))
);
afterAll(() => vi.unstubAllGlobals());

const inputByLabel = (container: TestHost.TestElement, label: string) =>
  Locator.get(
    container,
    Locator.attr(
      "id",
      String(
        Locator.get(
          container,
          Locator.and(Locator.tag("label"), Locator.text(label))
        ).attrs.for
      )
    )
  );

it("resolves all Personal sections before the catch-all and keeps the sidebar active", () => {
  for (const [path, child] of [
    ["/personal", "personal"],
    ["/personal/tasks", "personalTasks"],
    ["/personal/tracker", "personalTracker"],
  ] as const) {
    const route = Option.getOrThrow(AppRoute.parse(path));
    expect(AppRoute.print(route)).toBe(path);
    expect(PersonalNav.active(route)).toBe(true);
    expect(isStandaloneRoute(route) && standalonePages[route._tag]).toBe(child);
  }
});

it.effect(
  "lists, inspects, and changes manual tasks through the real API",
  () =>
    withPersonal((settle) =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(PersonalTasksPage, {});
        yield* settle;
        expect(root.text()).toContain("No personal tasks yet");
        expect(root.get(Locator.attr("aria-current", "page"))).toMatchObject({
          attrs: { href: "/personal/tasks" },
        });

        const write = (
          mutation: ReturnType<typeof taskMutations.claim>,
          created = false
        ) => runTaskOperation({ created, kind: "write", mutation });
        yield* write(
          taskMutations.create(
            "Review sample agreement",
            "2028-01-20",
            "Read the terms",
            "fixture-task"
          ),
          true
        );
        yield* write(
          taskMutations.create("Blocker example", "", "", "fixture-block"),
          true
        );
        Locator.fire(root.get(Locator.text("Refresh tasks")), "click");
        yield* settle;
        Locator.fire(
          root.get(Locator.text("Review sample agreement")),
          "click"
        );
        yield* settle;
        expect(root.text()).toContain("Revision 0");
        expect(root.text()).toContain("Read the terms");
        Locator.fire(root.get(Locator.text("Claim for 30 minutes")), "click");
        yield* settle;
        expect(root.text()).toContain("Claim: console");
        expect(root.text()).toContain("Confirm each proposed commitment");
        Locator.fire(root.get(Locator.text("Confirm commitment")), "click");
        yield* settle;
        expect(root.text()).toContain("Confirmed by owner");
        expect(root.text()).toContain("Verify task");

        const list = yield* runTaskOperation({ kind: "list" });
        if (list._tag !== "Listed") {
          return yield* Effect.fail("Expected task list");
        }
        const [claimed, blocker] = list.tasks;
        if (
          claimed === undefined ||
          claimed.activeClaim === null ||
          blocker === undefined
        ) {
          return yield* Effect.fail("Expected both fixture tasks");
        }
        expect(
          yield* Effect.result(write(taskMutations.claim(claimed)))
        ).toEqual(Result.fail("conflict"));
        yield* write(
          taskMutations.verify(claimed, claimed.activeClaim.claimToken, {
            digest: "fixture-digest",
            id: "fixture-ref",
            kind: "receipt",
            recordedAt: "2028-01-20T00:00:00Z",
            uri: "Fixture receipt",
          })
        );
        yield* write(taskMutations.block(blocker, "Waiting for a reply"));
        yield* write(taskMutations.recover);
        Locator.fire(root.get(Locator.text("Refresh tasks")), "click");
        yield* settle;
        expect(root.text()).toContain("Verified");
        expect(root.text()).toContain("Fixture receipt");
        expect(root.text()).toContain("Blocked");
      })
    )
);

it.effect("rejects impossible task deadlines before saving", () =>
  withPersonal((settle) =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(PersonalTasksPage, {});
      yield* settle;
      const input = (label: string) => inputByLabel(root.container, label);
      const form = root.get(Locator.attr("aria-label", "Create task"));
      const deadline = () =>
        input("Deadline (optional, YYYY-MM-DD or ISO timestamp)");
      Locator.fire(input("Title"), "input", {
        checked: false,
        value: "Review the annual plan",
      });
      Locator.fire(deadline(), "input", {
        checked: false,
        value: "2027-02-29",
      });
      yield* settle;
      Locator.fire(form, "submit");
      yield* settle;
      expect(Locator.textOf(root.get(Locator.attr("role", "alert")))).toContain(
        "Check the required fields and formats."
      );
      expect(root.text()).toContain("No personal tasks yet");

      Locator.fire(deadline(), "input", {
        checked: false,
        value: "2028-02-29",
      });
      yield* settle;
      Locator.fire(form, "submit");
      yield* settle;
      expect(root.text()).not.toContain("No personal tasks yet");
      expect(root.text()).toContain("2028-02-29");
    })
  )
);

it.effect("clears price-watch fields when switching to a refund", () =>
  withPersonal((settle) =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(PersonalTrackerPage, {});
      yield* settle;
      const input = (label: string) => inputByLabel(root.container, label);
      const currency = () => input("Currency (three-letter code)");
      const pick = (next: string) =>
        Effect.gen(function* () {
          Locator.fire(root.get(Locator.attr("role", "combobox")), "click", {
            pointerType: "",
          });
          yield* settle;
          Locator.fire(root.get(Locator.attr("data-value", next)), "click", {
            pointerType: "",
          });
          yield* settle;
        });
      yield* pick("price_watch");
      const target = () => input("Target price (minor units, e.g. cents)");
      Locator.fire(target(), "input", { checked: false, value: "900" });
      Locator.fire(currency(), "input", { checked: false, value: "USD" });
      yield* settle;
      expect(target().props.value).toBe("900");
      expect(currency().props.value).toBe("USD");
      yield* pick("refund");
      expect(input("Expected refund (optional, minor units)").props.value).toBe(
        ""
      );
      expect(currency().props.value).toBe("");
    })
  )
);

it.effect(
  "explains denied and unavailable access without exposing mutations",
  () =>
    Effect.gen(function* () {
      yield* withPersonal(
        (settle) =>
          Effect.gen(function* () {
            const root = yield* TestHost.mount(PersonalTasksPage, {});
            yield* settle;
            expect(root.text()).toContain("Only the configured Personal owner");
            expect(root.text()).not.toContain("Create task");
          }),
        enabled,
        other
      );
      yield* withPersonal(
        (settle) =>
          Effect.gen(function* () {
            const root = yield* TestHost.mount(PersonalTrackerPage, {});
            yield* settle;
            expect(root.text()).toContain(
              "disabled or its storage is unavailable"
            );
            expect(root.text()).not.toContain("Add tracker item");
          }),
        { ...enabled, CONSOLE_PERSONAL_ENABLED: "false" }
      );
    })
);

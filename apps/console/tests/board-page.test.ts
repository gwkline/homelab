import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { Locator, TestHost, TestQuery } from "effect/ui/testing";
import { afterEach, expect, vi } from "vitest";

import { BoardPage } from "../web/src/board/board-page.ts";

afterEach(() => vi.unstubAllGlobals());

it.effect(
  "opens a claimed task and clears Home data when Work access fails",
  () =>
    Effect.gen(function* () {
      vi.stubGlobal("location", new URL("https://console.test/board"));
      const message = {
        by: { actor: "homelab:user:hermes" },
        channel: "tasks",
        createdAt: "2027-01-01T10:00:00Z",
        id: "2",
        task: {
          claim: {
            actor: "homelab:user:t3code",
            until: "2027-01-01T10:15:00Z",
          },
          for: null,
          reason: null,
          result: null,
          state: "claimed",
        },
        text: "Check backup status",
      };
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ tasks: [{ message, replies: 1 }] })
        )
        .mockResolvedValueOnce(
          Response.json({
            message,
            replies: [{ ...message, id: "4", text: "Backup finished" }],
          })
        )
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
      yield* Effect.gen(function* () {
        const root = yield* TestHost.mount(BoardPage, {});
        const settle = Effect.gen(function* () {
          yield* TestHost.settle;
          yield* TestClock.adjust("250 millis");
          yield* TestHost.settle;
        });
        const click = (label: string) => {
          const button = Locator.all(
            root.container,
            Locator.tag("button")
          ).find((node) => Locator.textOf(node) === label);
          if (button) {
            Locator.fire(button, "click");
          }
          expect(button).toBeDefined();
        };
        yield* settle;
        expect(root.text()).toContain("Claimed by t3code");
        click("Open #2");
        yield* settle;
        expect(root.text()).toContain("Backup finished");
        click("Work");
        yield* settle;
        expect(root.text()).not.toContain("Backup finished");
        expect(root.text()).toContain("Only Console operators");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            TestQuery.layer(),
            Layer.succeed(FetchHttpClient.Fetch, send)
          )
        )
      );
    })
);

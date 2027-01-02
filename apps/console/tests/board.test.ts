import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { List, Thread } from "@homelab/api/board";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { expect, vi } from "vitest";

import { makeBoard } from "../../console-board/board.ts";
import { boardRoutes } from "../server/src/board-route.ts";

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "restricts Board to operators and shares durable tasks with competing agents",
  () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(path.join(tmpdir(), "console-board-"));
      writeFileSync(
        path.join(dir, "users"),
        "owner=owner@example.test\nreader=reader@example.test"
      );
      const env = ConfigProvider.fromEnvRecord({
        CONSOLE_ACTION_ACTORS: "owner",
        CONSOLE_AUTH_DIR: dir,
        CONSOLE_BOARD_URL: "http://board.test/api/board",
        CONSOLE_TRUST_TAILNET_LOGIN: "true",
      });
      let board = makeBoard(dir);
      const app = HttpRouter.toWebHandler(
        boardRoutes.pipe(
          HttpRouter.provideRequest(NodeFileSystem.layer),
          Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
        )
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => app.dispose()).pipe(
          Effect.andThen(Effect.promise(() => board.close())),
          Effect.ensuring(
            Effect.sync(() => {
              vi.unstubAllGlobals();
              rmSync(dir, { force: true, recursive: true });
            })
          )
        )
      );
      vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(url, init);
        expect(req.headers.get("x-console-board")).toBe("home");
        expect(req.headers.get("x-console-actor")).toBe("owner");
        return board.serve(req, "console-owner");
      });
      const call = (operation: unknown, user = "owner", site = "same-origin") =>
        Effect.promise(() =>
          app.handler(
            new Request("https://console.test/api/board", {
              body: json({ operation, scope: "home" }),
              headers: {
                "content-type": "application/json",
                "sec-fetch-site": site,
                "tailscale-user-login": `${user}@example.test`,
              },
              method: "POST",
            })
          )
        );
      const agent = (actor: string, endpoint: string, body?: unknown) =>
        Effect.promise(() =>
          board.serve(
            new Request(`http://board.test/api/board/${endpoint}`, {
              ...(body === undefined
                ? {}
                : { body: json(body), method: "POST" }),
              headers: {
                "content-type": "application/json",
                "x-board-can": "*=all",
                "x-homelab-actor": "forged",
              },
            }),
            actor
          )
        );
      const listener = "http://console-board.agents.svc:8901/api/board";
      const discovery = yield* Effect.promise(() =>
        board.serve(new Request(listener), "hermes", listener)
      );
      expect(yield* Effect.promise(() => discovery.json())).toMatchObject({
        audience: listener,
        url: listener,
      });
      const list = { kind: "list" };
      expect((yield* call(list, "reader")).status).toBe(403);
      expect((yield* call(list, "owner", "cross-site")).status).toBe(403);
      expect((yield* call({ id: "../grants", kind: "thread" })).status).toBe(
        400
      );
      expect((yield* agent("hermes", "grants")).status).toBe(403);
      expect(
        (yield* call({
          channel: "tasks",
          kind: "create",
          text: "Check backups",
        })).status
      ).toBe(201);
      const response = yield* call(list);
      expect(response.status).toBe(200);
      const { tasks } = yield* Schema.decodeUnknownEffect(List)(
        yield* Effect.promise(() => response.json())
      );
      const id = tasks[0]?.message.id;
      expect(id).toBeDefined();
      expect(tasks[0]?.message.by.actor).toBe("homelab:user:console-owner");
      const claim = yield* agent("hermes", `tasks/${id}/claim`, {});
      expect(claim.ok).toBe(true);
      expect((yield* agent("t3code", `tasks/${id}/claim`, {})).status).toBe(
        409
      );
      expect(
        (yield* call({ id, kind: "reply", text: "Any findings?" })).status
      ).toBe(201);
      expect(
        (yield* agent("hermes", "messages", { re: id, text: "Checked" })).status
      ).toBe(201);
      yield* Effect.promise(() => board.close());
      board = makeBoard(dir);
      const thread = yield* call({ id, kind: "thread" });
      expect(thread.status).toBe(200);
      const data = yield* Schema.decodeUnknownEffect(Thread)(
        yield* Effect.promise(() => thread.json())
      );
      expect(data.message.task.claim?.actor).toBe("homelab:user:hermes");
      expect(data.replies.map((post) => post.text)).toEqual([
        "Any findings?",
        "Checked",
      ]);
    })
);

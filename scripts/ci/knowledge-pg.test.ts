import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { startKnowledgePostgres } from "./knowledge-pg.ts";

it.effect(
  "knowledge Postgres builds, starts detached, and retries the TCP probe until ready",
  () =>
    Effect.gen(function* verify() {
      const calls: string[][] = [];
      let attempts = 0;
      const fiber = yield* startKnowledgePostgres((...args) =>
        Effect.sync(() => {
          calls.push(args);
          if (args[0] !== "exec") {
            return 0;
          }
          attempts += 1;
          return attempts === 1 ? 1 : 0;
        })
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(fiber);
      const probe = [
        "exec",
        "knowledge-pg",
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        "knowledge",
      ];
      expect(calls).toStrictEqual([
        ["build", "-t", "knowledge-pg", "apps/knowledge/tests/postgres"],
        [
          "run",
          "-d",
          "--name",
          "knowledge-pg",
          "-p",
          "5432:5432",
          "-e",
          "POSTGRES_PASSWORD=knowledge",
          "-e",
          "POSTGRES_DB=knowledge",
          "knowledge-pg",
        ],
        probe,
        probe,
      ]);
    })
);

it.effect(
  "knowledge Postgres preserves Docker build and start failure codes without probing",
  () =>
    Effect.gen(function* verify() {
      for (const failedCommand of ["build", "run"]) {
        const calls: string[] = [];
        const result = yield* startKnowledgePostgres((command) =>
          Effect.sync(() => {
            calls.push(command);
            return command === failedCommand ? 17 : 0;
          })
        ).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            code: 17,
            message: expect.stringMatching(/Failed to build or start/u),
          },
        });
        expect(calls).toStrictEqual(
          failedCommand === "build" ? ["build"] : ["build", "run"]
        );
      }
    })
);

it.effect(
  "knowledge Postgres times out if Docker never completes the build",
  () =>
    Effect.gen(function* verify() {
      const fiber = yield* startKnowledgePostgres(() => Effect.never).pipe(
        Effect.result,
        Effect.forkChild
      );
      yield* TestClock.adjust("5 minutes");
      const result = yield* Fiber.join(fiber);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          message: expect.stringMatching(/Timed out building or starting/u),
        },
      });
    })
);

it.effect(
  "knowledge Postgres prints container logs if no probe reports readiness",
  () =>
    Effect.gen(function* verify() {
      const calls: string[][] = [];
      const fiber = yield* startKnowledgePostgres((...args) =>
        Effect.sync(() => {
          calls.push(args);
          return args[0] === "exec" || args[0] === "logs" ? 1 : 0;
        })
      ).pipe(Effect.result, Effect.forkChild);
      yield* TestClock.adjust("1 minute");
      const result = yield* Fiber.join(fiber);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          message: expect.stringMatching(/Timed out waiting.*TCP/u),
        },
      });
      expect(calls.filter(([command]) => command === "exec").length).toBe(60);
      expect(calls.at(-1)).toStrictEqual(["logs", "knowledge-pg"]);
    })
);

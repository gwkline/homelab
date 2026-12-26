import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import { awaitKnowledgePostgres } from "./knowledge-pg.ts";

const started = (status: number) => Effect.succeedSome(status);

it.effect(
  "knowledge Postgres waits for the background start, then retries the TCP probe until ready",
  () =>
    Effect.gen(function* verify() {
      const calls: string[][] = [];
      let polls = 0;
      let attempts = 0;
      const fiber = yield* awaitKnowledgePostgres(
        Effect.sync(() => {
          polls += 1;
          return polls === 1 ? Option.none<number>() : Option.some(0);
        }),
        (...args) =>
          Effect.sync(() => {
            calls.push(args);
            attempts += 1;
            return attempts === 1 ? 1 : 0;
          })
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("500 millis");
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
      expect(calls).toStrictEqual([probe, probe]);
    })
);

it.effect(
  "knowledge Postgres preserves the background failure code without probing",
  () =>
    Effect.gen(function* verify() {
      const calls: string[] = [];
      const result = yield* awaitKnowledgePostgres(started(17), (command) =>
        Effect.sync(() => {
          calls.push(command);
          return 0;
        })
      ).pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          code: 17,
          message: expect.stringMatching(/Failed to build or start/u),
        },
      });
      expect(calls).toStrictEqual([]);
    })
);

it.effect(
  "knowledge Postgres times out if the background start never finishes",
  () =>
    Effect.gen(function* verify() {
      const fiber = yield* awaitKnowledgePostgres(
        Effect.succeed(Option.none<number>()),
        () => Effect.succeed(0)
      ).pipe(Effect.result, Effect.forkChild);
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
      const fiber = yield* awaitKnowledgePostgres(started(0), (...args) =>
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

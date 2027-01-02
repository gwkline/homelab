// The boundary that turns a throw into a watch failure: nothing thrown reaches
// a log, and a refusal travelling with a throw is still a refusal.
import { it } from "@effect/vitest";
import { Cause, Effect, Fiber, Logger, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { contained } from "../src/contained.ts";
import { kubernetesError } from "../src/errors.ts";
import type { KubernetesError } from "../src/errors.ts";
import { externalSecretSpec } from "../src/kinds/external-secrets.ts";
import { defaultPolicy, withReconnect } from "../src/reconnect.ts";
import { delivered } from "./held-watch.ts";
import { relisting } from "./relisting-watch.ts";

const PATH = "/apis/synthetic/v1/things";

const logged = () => {
  const lines: string[] = [];
  return {
    layer: Logger.layer([
      Logger.map(Logger.formatJson, (line) => {
        lines.push(line);
      }),
    ]),
    lines,
  };
};

// Marked at both ends, so that any copy of it in a log line can be found.
const marked = (text: string) => `zq7${text}7qz`;

class CustomError extends Error {
  override name = "CustomError";
}

const How = Schema.Literals([
  "Error",
  "TypeError",
  "URIError",
  "subclass",
  "renamed",
  "string",
  "object",
]);

const thrownValue = (how: typeof How.Type, text: string, input: unknown) => {
  const mark = marked(text);
  const detail = `${mark} ${JSON.stringify(input)}`;
  if (how === "string") {
    return detail;
  }
  if (how === "object") {
    return { [mark]: input, _tag: mark, message: detail, name: mark };
  }
  if (how === "subclass") {
    return new CustomError(detail, { cause: input });
  }
  const kinds = { Error, TypeError, URIError, renamed: Error };
  const error = new kinds[how](detail, { cause: new Error(detail) });
  error.stack = detail;
  if (how === "renamed") {
    error.name = mark;
    Object.defineProperty(error, "constructor", { value: { name: mark } });
  }
  return error;
};

const CLASSES: Record<typeof How.Type, string> = {
  Error: "Error",
  TypeError: "TypeError",
  URIError: "URIError",
  object: "a value that is not an Error",
  renamed: "Error",
  string: "a value that is not an Error",
  subclass: "Error",
};

const assertUnmarked = (lines: readonly string[]) => {
  for (const line of lines) {
    assert.notInclude(line, "zq7");
    assert.notInclude(line, "7qz");
  }
};

it.effect.prop(
  "logs a throw by its class and place alone",
  [How, Schema.String],
  ([how, text]) => {
    const log = logged();
    return Effect.gen(function* () {
      const error = yield* contained(PATH, () =>
        Stream.die(thrownValue(how, text, { [marked(text)]: marked(text) }))
      ).pipe(Stream.runDrain, Effect.flip);
      assert.strictEqual(error.status, 0);
      assert.strictEqual(log.lines.length, 1);
      assert.include(
        log.lines[0],
        `the watch of ${PATH} threw ${CLASSES[how]}`
      );
      assertUnmarked(log.lines);
    }).pipe(Effect.provide(log.layer));
  },
  { arbitrary: { runs: 100 } }
);

it.effect.prop(
  "logs nothing of an object a feed's decoder threw over",
  [How, Schema.String, Schema.Literals(["list", "watch line"])],
  ([how, text, where]) => {
    const log = logged();
    const input = {
      metadata: {
        annotations: { note: marked(text) },
        name: marked("name"),
        namespace: "synthetic",
        uid: "uid",
      },
    };
    return Effect.gen(function* () {
      const watch = yield* relisting(
        (kubernetes, hooks) =>
          kubernetes.watchKind(
            {
              ...externalSecretSpec,
              decode: (json) =>
                Effect.suspend(() => Effect.die(thrownValue(how, text, json))),
            },
            hooks
          ),
        "ignores",
        [where === "list" ? [input] : []]
      );
      yield* delivered;
      if (where === "watch line") {
        yield* watch.send({ object: input, type: "ADDED" });
      }
      assert.isTrue(log.lines.some((line) => line.includes("threw")));
      assertUnmarked(log.lines);
    }).pipe(Effect.provide([log.layer, TestClock.layer()]), Effect.scoped);
  },
  { arbitrary: { runs: 30 } }
);

const Refusal = Schema.Struct({
  defectFirst: Schema.Boolean,
  kind: Schema.Literals(["list", "watch"]),
  other: Schema.Boolean,
  status: Schema.Literals([401, 403]),
  thrown: Schema.Boolean,
});

const causeOf = (
  refusal: KubernetesError,
  { defectFirst, other, thrown }: typeof Refusal.Type
) => {
  const gone = Cause.fail(kubernetesError("watch", "gone", 410));
  const failed = other
    ? Cause.combine(gone, Cause.fail(refusal))
    : Cause.fail(refusal);
  if (!thrown) {
    return failed;
  }
  const died = Cause.die("boom");
  return defectFirst
    ? Cause.combine(died, failed)
    : Cause.combine(failed, died);
};

it.effect.prop(
  "keeps a refusal wherever it sits in the cause",
  [Refusal],
  ([given]) => {
    const log = logged();
    const refusal = kubernetesError(given.kind, "refused", given.status);
    const attempt = () =>
      contained(PATH, () =>
        Stream.concat(
          Stream.succeed("reading"),
          Stream.failCause(causeOf(refusal, given))
        )
      );
    return Effect.gen(function* () {
      const error = yield* attempt().pipe(Stream.runDrain, Effect.flip);
      assert.strictEqual(error, refusal);

      const statuses: string[] = [];
      const feed = yield* withReconnect(attempt, defaultPolicy, {
        onStatus: (status) =>
          Effect.sync(() => {
            statuses.push(status._tag);
          }),
      }).pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
      yield* delivered;
      assert.include(statuses, "permanent");
      assert.notInclude(statuses, "reconnecting");
      yield* Fiber.interrupt(feed);
    }).pipe(Effect.provide([log.layer, TestClock.layer()]), Effect.scoped);
  },
  { arbitrary: { runs: 40 } }
);

it.effect("leaves a failure with nothing thrown as it was", () =>
  Effect.gen(function* () {
    const failure = kubernetesError("watch", "gone", 410);
    const error = yield* contained(PATH, () => Stream.fail(failure)).pipe(
      Stream.runDrain,
      Effect.flip
    );
    assert.strictEqual(error, failure);
  })
);

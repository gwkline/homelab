import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, FileSystem } from "effect";

import { runCommand, withKind } from "../src/kind.ts";
import { fakeSpawner } from "./fake-spawner.ts";

it.effect.each([
  {
    exit: "success",
    keep: false,
    calls: ["acquire", "use", "release"],
    scratchKept: false,
  },
  {
    exit: "acquire",
    keep: false,
    calls: ["acquire", "kubectl get pods -A", "release"],
    scratchKept: false,
  },
  {
    exit: "use",
    keep: false,
    calls: ["acquire", "use", "kubectl get pods -A", "release"],
    scratchKept: false,
  },
  {
    exit: "use",
    keep: true,
    calls: ["acquire", "use", "kubectl get pods -A"],
    scratchKept: true,
  },
  {
    exit: "cleanup",
    keep: false,
    calls: ["acquire", "use", "release", "kind delete cluster --name test"],
    scratchKept: true,
  },
])(
  "handles a $exit exit with keep=$keep",
  ({ exit, keep, calls, scratchKept }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const actual: string[] = [];
      let scratch = "";
      const spawner = fakeSpawner(({ command, args, options }) => {
        actual.push([command, ...args].join(" "));
        expect(options.cwd).toBe("/workspace");
        expect(options.env?.["KUBECONFIG"]).toBe(`${scratch}/kubeconfig`);
        return { code: command === "kubectl" ? 1 : 0 };
      });
      const result = yield* withKind(
        {
          acquire: (kind) =>
            Effect.gen(function* () {
              actual.push("acquire");
              ({ scratch } = kind);
              expect(scratch).toContain("kind-test-");
              expect(kind.env["KUBECONFIG"]).toBe(kind.kubeconfig);
              expect(yield* fs.exists(scratch)).toBe(true);
              if (exit === "acquire") {
                return yield* Effect.fail("provisioning failed");
              }
            }),
          cluster: "test",
          cwd: "/workspace",
          keep,
          release: () =>
            Effect.gen(function* () {
              actual.push("release");
              expect(yield* fs.exists(scratch)).toBe(true);
              if (exit === "cleanup") {
                return yield* Effect.fail("release failed");
              }
            }),
          scratchPrefix: "kind-test-",
        },
        () =>
          Effect.gen(function* () {
            actual.push("use");
            if (exit === "use") {
              return yield* Effect.fail("checks failed");
            }
            return "verified";
          })
      ).pipe(Effect.provide(spawner), Effect.exit);
      try {
        expect(actual).toEqual(calls);
        expect(yield* fs.exists(scratch)).toBe(scratchKept);
        if (exit === "success") {
          expect(result).toEqual(Exit.succeed("verified"));
        } else {
          expect(
            Exit.isFailure(result) && Cause.pretty(result.cause)
          ).toContain(
            {
              acquire: "provisioning failed",
              cleanup: "release failed",
              use: "checks failed",
            }[exit]
          );
        }
      } finally {
        if (scratch !== "") {
          yield* fs.remove(scratch, { force: true, recursive: true });
        }
      }
    }).pipe(Effect.provide(nodeFileSystem))
);

it.effect("captures empty stdout and fails with a typed command error", () =>
  Effect.gen(function* () {
    const spawner = fakeSpawner(({ args }) => ({
      code: args.length === 0 ? 0 : 7,
    }));
    const output = yield* runCommand("test", [], { stdout: "capture" }).pipe(
      Effect.provide(spawner)
    );
    const error = yield* runCommand("test", ["argument"]).pipe(
      Effect.provide(spawner),
      Effect.flip
    );
    expect(output).toBe("");
    expect(error._tag).toBe("KindCommandError");
    expect(error.message).toBe("test argument failed (exit 7)");
  })
);

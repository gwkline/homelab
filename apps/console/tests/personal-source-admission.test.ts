import { it } from "@effect/vitest";
import {
  admitPersonalSource,
  withPersonalSource,
} from "@homelab/domain/personal-scope";
import { Effect } from "effect";
import { expect, vi } from "vitest";

it.effect("denies ambiguous and mixed scopes before invoking the adapter", () =>
  Effect.gen(function* () {
    const adapter = vi.fn(() => Effect.succeed("safe fixture"));
    for (const source of [
      undefined,
      null,
      "",
      "legacy",
      "mixed",
      "mail",
      {},
      ["manual", "other"],
    ]) {
      expect(admitPersonalSource(source)).toBeNull();
      expect(yield* withPersonalSource(source, adapter)).toBeNull();
    }
    expect(adapter).not.toHaveBeenCalled();
    expect(yield* withPersonalSource("manual", adapter)).toBe("safe fixture");
    expect(adapter).toHaveBeenCalledTimes(1);
  })
);

it.effect("does not leak source errors to logs", () =>
  Effect.gen(function* () {
    const logger = vi.spyOn(console, "error");
    expect(
      yield* withPersonalSource("manual", () => Effect.fail("private-sentinel"))
    ).toBeNull();
    expect(logger).not.toHaveBeenCalled();
    logger.mockRestore();
  })
);

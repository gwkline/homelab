import { Effect, Layer } from "effect";

import type { Digest } from "./digest.ts";
import type { PinnedDigest } from "./pinned.ts";
import { Registry } from "./registry.ts";

// An in-memory manifest boundary for tests: the handler answers each
// repository/digest pair, and the test keeps its own record of the calls.
export const RegistryFake = (
  children: (repository: string, digest: string) => readonly Digest[],
  pins: (
    repository: string,
    digest: Digest,
    revision: string
  ) => readonly PinnedDigest[] = () => []
): Layer.Layer<Registry> =>
  Layer.succeed(Registry)(
    Registry.of({
      manifestChildren: (repository, digest) =>
        Effect.succeed(children(repository, digest)),
      releasePins: (repository, digest, revision) =>
        Effect.succeed(pins(repository, digest, revision)),
    })
  );

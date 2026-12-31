import { Context, Effect, Layer, Ref, Schema } from "effect";

import { Digest } from "./digest.ts";
import { PinnedDigest } from "./pinned.ts";
import type { RegistryError } from "./registry-error.ts";
import { registryError } from "./registry-error.ts";

// The manifest side of GHCR, which the GitHub API does not expose: an image
// index lists the platform images and BuildKit attestation manifests it
// points at, and those must be kept with the version that references them.
// The read is anonymous, exactly as the deployer pulls, so no credential
// reaches this boundary.
export interface RegistryShape {
  readonly manifestChildren: (
    repository: string,
    digest: string
  ) => Effect.Effect<readonly Digest[], RegistryError>;
  readonly releasePins: (
    repository: string,
    digest: Digest,
    revision: string
  ) => Effect.Effect<readonly PinnedDigest[], RegistryError>;
}

export class Registry extends Context.Service<Registry, RegistryShape>()(
  "homelab/GhcrRetention/Registry"
) {}

const REGISTRY_HOST = "https://ghcr.io";
const TOKEN_URL = `${REGISTRY_HOST}/token`;
const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

const PullToken = Schema.Struct({ token: Schema.String });
const ManifestIndex = Schema.Struct({
  manifests: Schema.optional(Schema.Array(Schema.Struct({ digest: Digest }))),
});
const ReleaseIndex = Schema.Struct({
  annotations: Schema.Struct({
    "io.homelab.release.digests": Schema.fromJsonString(
      Schema.Record(Schema.String, Digest)
    ),
    "io.homelab.release.revision": Schema.String,
  }),
});

const releasePins = (
  repository: string,
  revision: string,
  { annotations }: typeof ReleaseIndex.Type
) =>
  Effect.gen(function* pinsFromReleaseIndex() {
    const images = Object.entries(annotations["io.homelab.release.digests"]);
    const invalid = registryError("decode", "invalid release digest map");
    if (
      annotations["io.homelab.release.revision"] !== revision ||
      images.length === 0
    ) {
      return yield* invalid;
    }
    const prefix = `ghcr.io/${repository.split("/")[0]}/`;
    const decodePin = ([image, digest]: (typeof images)[number]) =>
      image.startsWith(prefix)
        ? Schema.decodeEffect(PinnedDigest)({
            digest,
            package: image.slice(prefix.length),
          }).pipe(Effect.mapError(() => invalid))
        : Effect.fail(invalid);
    return yield* Effect.all(images.map(decodePin));
  });

type BodySchema = Schema.Codec<unknown, unknown, never, never>;

const bodyOf = (response: Response): Effect.Effect<unknown, RegistryError> =>
  // `Response.json` is typed `any`; naming the result unknown keeps the
  // schema below the only thing that turns it into a value.
  Effect.tryPromise({
    catch: () =>
      registryError(
        "decode",
        "ghcr.io answered with something that is not JSON"
      ),
    try: () => response.json(),
  });

const statusKind = (status: number): "auth" | "http" =>
  status === 401 || status === 403 ? "auth" : "http";

const requestJson = <S extends BodySchema>(
  url: string,
  headers: Readonly<Record<string, string>>,
  schema: S
): Effect.Effect<S["Type"], RegistryError> =>
  Effect.gen(function* requestJsonProgram() {
    const response = yield* Effect.tryPromise({
      catch: () => registryError("network", "cannot reach ghcr.io"),
      try: () => fetch(url, { headers }),
    });
    if (!response.ok) {
      return yield* registryError(
        statusKind(response.status),
        `ghcr.io answered HTTP ${response.status}`
      );
    }
    const body = yield* bodyOf(response);
    return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(() =>
        registryError("decode", "ghcr.io answered with the wrong shape")
      )
    );
  });

const tokenUrl = (repository: string): string =>
  `${TOKEN_URL}?scope=${encodeURIComponent(`repository:${repository}:pull`)}`;

const manifestUrl = (repository: string, digest: string): string =>
  `${REGISTRY_HOST}/v2/${repository}/manifests/${digest}`;

const pullToken = (
  tokens: Ref.Ref<ReadonlyMap<string, string>>,
  repository: string
): Effect.Effect<string, RegistryError> =>
  Effect.gen(function* pullTokenProgram() {
    const cached = (yield* Ref.get(tokens)).get(repository);
    if (cached !== undefined) {
      return cached;
    }
    const answer = yield* requestJson(tokenUrl(repository), {}, PullToken);
    yield* Ref.update(
      tokens,
      (cache) => new Map([...cache, [repository, answer.token] as const])
    );
    return answer.token;
  });

export const RegistryLive: Layer.Layer<Registry> = Layer.effect(
  Registry,
  Effect.gen(function* registryLiveProgram() {
    const tokens = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
    return Registry.of({
      manifestChildren: (repository, digest) =>
        Effect.gen(function* manifestChildrenProgram() {
          const token = yield* pullToken(tokens, repository);
          const index = yield* requestJson(
            manifestUrl(repository, digest),
            { accept: ACCEPT, authorization: `Bearer ${token}` },
            ManifestIndex
          );
          return (index.manifests ?? []).map((manifest) => manifest.digest);
        }),
      releasePins: (repository, digest, revision) =>
        Effect.gen(function* readReleasePins() {
          const token = yield* pullToken(tokens, repository);
          const index = yield* requestJson(
            manifestUrl(repository, digest),
            { accept: ACCEPT, authorization: `Bearer ${token}` },
            ReleaseIndex
          );
          return yield* releasePins(repository, revision, index);
        }),
    });
  })
);

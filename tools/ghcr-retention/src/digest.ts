/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Schema } from "effect";

// A container version's name is its content digest, and a digest pinned in
// the repo is the same shape. Both rules read digests, so the shape is
// checked once here rather than trusted from a string.
export const Digest = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u)
);
export type Digest = typeof Digest.Type;

// Cosign tags an artifact with the digest it signs: sha256-<hex>.sig,
// sha256-<hex>.att. The tag, not the artifact's own digest, carries the
// link back to the image.
export const digestHex = (digest: string): string =>
  digest.startsWith("sha256:") ? digest.slice("sha256:".length) : digest;

export const signatureTag = (digest: string): string =>
  `sha256-${digestHex(digest)}`;

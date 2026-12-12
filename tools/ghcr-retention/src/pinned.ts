/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Schema } from "effect";

import { Digest } from "./digest.ts";

// A digest pinned in the repo, keyed by the package path the retention
// script compares against. The package includes its "homelab/" prefix
// because that is the part of the image reference the script matched.
export const PinnedDigest = Schema.Struct({
  digest: Digest,
  package: Schema.String.check(Schema.isPattern(/^homelab\/[a-z0-9/_-]+$/u)),
});
export type PinnedDigest = typeof PinnedDigest.Type;

const escape = (value: string): string =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const compare = (left: PinnedDigest, right: PinnedDigest): number => {
  const a = `${left.package} ${left.digest}`;
  const b = `${right.package} ${right.digest}`;
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

// The pattern the checkout is searched for: an image reference this repo
// publishes, pinned to a digest. git grep reads only tracked files, which is
// what makes a pinned digest a promise the retention must keep.
export const pinnedPattern = (owner: string): string =>
  `ghcr\\.io/${escape(owner)}/homelab/[a-z0-9/_-]+@sha256:[0-9a-f]{64}`;

// git grep prints one match per line. The script reduced each to
// "<package> <digest>" and sorted the unique pairs; this keeps that order so
// the plan is readable the same way.
export const parsePinned = (
  output: string,
  owner: string
): readonly PinnedDigest[] => {
  const pattern = new RegExp(
    `ghcr\\.io/${escape(owner)}/homelab/([a-z0-9/_-]+)@(sha256:[0-9a-f]{64})`,
    "gu"
  );
  const seen = new Set<string>();
  const pinned: PinnedDigest[] = [];
  for (const match of output.matchAll(pattern)) {
    const [, name, digest] = match;
    if (name === undefined || digest === undefined) {
      continue;
    }
    const key = `homelab/${name} ${digest}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    pinned.push({ digest, package: `homelab/${name}` });
  }
  return pinned.toSorted(compare);
};

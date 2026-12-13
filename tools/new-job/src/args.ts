import { Effect, Schema } from "effect";

import { newJobError } from "./errors.ts";
import type { NewJobError } from "./errors.ts";

// The old script's command line, unchanged:
//
//   new-job [--print] [--repo <owner/name>] <name> '<command>'
//
// The name and the command are what the operator wants run; the repo chooses
// the clone the entrypoint changes into. `--print` is a dry render, and the
// default repo is the one scripts/new-job.sh shipped with.
export const USAGE =
  "usage: new-job [--print] [--repo <owner/name>] <name> '<command>'";

export const DEFAULT_REPO = "gwkline/homelab";

const DnsSubdomain = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u)
).check(Schema.isMaxLength(253));

// The old script only required a slash, then stripped through the first one
// for the clone directory; the pattern keeps any nested path the shell
// accepted while rejecting a bare name the shell would have sent to kubectl.
const Repo = Schema.String.check(Schema.isPattern(/^[^\s/]+\/\S+$/u));

const Invocation = Schema.Struct({
  command: Schema.NonEmptyString,
  name: DnsSubdomain,
  print: Schema.Boolean,
  repo: Repo,
});
export type NewJobRequest = typeof Invocation.Type;

interface RawInvocation {
  readonly command: string;
  readonly name: string;
  readonly print: boolean;
  readonly repo: string;
}

const usage = (): NewJobError => newJobError("usage", USAGE);

// Arguments before the first positional are flags; everything after it,
// including tokens that look like flags, is the command. That is how the old
// script let a command carry its own options without escaping them.
const splitFlags = (
  argv: readonly string[]
): Effect.Effect<RawInvocation, NewJobError> => {
  let index = 0;
  let parsingFlags = true;
  let print = false;
  let repo = DEFAULT_REPO;
  while (parsingFlags && index < argv.length) {
    const argument = argv[index];
    if (argument === undefined) {
      break;
    }
    if (argument === "--") {
      index += 1;
      parsingFlags = false;
    } else if (argument === "--print") {
      print = true;
      index += 1;
    } else if (argument === "--repo") {
      const value = argv[index + 1];
      if (value === undefined) {
        return Effect.fail(usage());
      }
      repo = value;
      index += 2;
    } else if (argument.startsWith("-")) {
      return Effect.fail(usage());
    } else {
      parsingFlags = false;
    }
  }
  const positionals = argv.slice(index);
  const [name] = positionals;
  const commandParts = positionals.slice(1);
  if (name === undefined || commandParts.length === 0) {
    return Effect.fail(usage());
  }
  return Effect.succeed({
    command: commandParts.join(" "),
    name,
    print,
    repo,
  });
};

const decodeInvocation = (
  raw: RawInvocation
): Effect.Effect<NewJobRequest, NewJobError> =>
  Schema.decodeEffect(Invocation)(raw).pipe(Effect.mapError(() => usage()));

export const decodeArgs = (
  argv: readonly string[]
): Effect.Effect<NewJobRequest, NewJobError> =>
  splitFlags(argv).pipe(Effect.flatMap(decodeInvocation));

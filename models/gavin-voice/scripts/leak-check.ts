import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Schema } from "effect";
import { Command } from "effect/cli";

import {
  corpusRoot,
  decodeText,
  normalize,
  pythonSpace,
  readText,
  strip,
  stripStart,
} from "./corpus-io.ts";

const frozenSha =
  "14013551ce174c5bcb1454e10c2429a2fd38e4331dcd98448fcd82db06581627";
const subjectPrefix = `(?:email thread|email with the subject):${pythonSpace}*`;
const holdoutSubject = new RegExp(
  `${subjectPrefix}"([^\\n]+)"${pythonSpace}*$`,
  "u"
);
const exampleSubject = new RegExp(`${subjectPrefix}"([^"]+)"`, "u");
const replyPrefix = new RegExp(
  `^(?:Re|Fwd|FW)${pythonSpace}*:${pythonSpace}*`,
  "iu"
);

// Casefold each code point independently: unlike lowercasing a whole string,
// final sigma does not depend on context, and expansions such as ß → ss apply.
const casefold = (text: string) =>
  Array.from(text, (char) => {
    if (char === "ı") {
      return char;
    }
    if (char === "ẞ") {
      return "ss";
    }
    if (/\p{Script=Cherokee}/u.test(char)) {
      return char.toUpperCase();
    }
    return char.toUpperCase().toLowerCase();
  }).join("");

const topicOf = (subject: string) =>
  casefold(strip(subject.replace(replyPrefix, "")));

const holdoutRow = Schema.Struct({
  channel: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  real: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const exampleRow = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        content: Schema.optionalKey(Schema.NullOr(Schema.String)),
        role: Schema.optionalKey(Schema.String),
      })
    )
  ),
});
type Holdout = typeof holdoutRow.Type;
type Example = typeof exampleRow.Type;

// Match Python's splitlines separators; CR was already translated to LF.
// oxlint-disable-next-line no-control-regex
const jsonLines = /[\n\u000B\u000C\u001C-\u001E\u0085\u2028\u2029]/u;
class InvalidJsonl extends Data.TaggedError("InvalidJsonl")<{
  message: string;
}> {}

const loadRows = <S extends Schema.Constraint>(
  schema: S,
  raw: string,
  path: string
) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
  return Effect.forEach(raw.split(jsonLines), (line, index) =>
    strip(line)
      ? decode(line).pipe(
          Effect.map((row) => [row]),
          Effect.mapError(
            () =>
              new InvalidJsonl({
                message: `Invalid corpus JSONL in ${path} at line ${index + 1}`,
              })
          )
        )
      : Effect.succeed([])
  ).pipe(Effect.map((rows) => rows.flat()));
};

const hits = (count: number) => ({ hits: count, pass: count === 0 });
const artifact = (content: string) => stripStart(content).startsWith("+");

const check = (
  label: string,
  holdout: readonly Holdout[],
  examples: readonly Example[]
) => {
  const reals = new Set<string>();
  const emailPrefixes: string[] = [];
  const textReals = new Set<string>();
  const subjects = new Set<string>();
  const topics = new Set<string>();
  let holdoutPlus = 0;
  for (const { channel, prompt, real } of holdout) {
    if (real) {
      const normalized = normalize(real);
      reals.add(normalized);
      if (channel === "text") {
        textReals.add(normalized);
      } else if (channel === "email") {
        emailPrefixes.push([...normalized].slice(0, 80).join(""));
      }
      holdoutPlus += Number(artifact(real));
    }
    if (channel === "email") {
      const subject = holdoutSubject.exec(prompt ?? "")?.[1];
      if (subject !== undefined) {
        subjects.add(strip(subject));
        topics.add(topicOf(subject));
      }
    }
  }
  const phrases = [...topics].filter(
    (topic) => [...topic].length >= 12 && topic.includes(" ")
  );
  const counters = { assistant: 0, incoming: 0, plus: 0, subject: 0, text: 0 };
  for (const { messages } of examples) {
    const assistant =
      messages?.find(({ role }) => role === "assistant")?.content ?? "";
    const user = messages?.find(({ role }) => role === "user")?.content ?? "";
    const normalized = normalize(assistant);
    counters.assistant += Number(reals.has(normalized));
    counters.incoming += Number(
      emailPrefixes.some((prefix) => prefix !== "" && user.includes(prefix))
    );
    counters.text += Number(textReals.has(normalized));
    counters.plus += Number(artifact(assistant));
    const subject = exampleSubject.exec(user)?.[1];
    if (subject !== undefined) {
      const own = strip(subject);
      const foldedUser = casefold(user);
      counters.subject += Number(
        subjects.has(own) ||
          topics.has(topicOf(own)) ||
          phrases.some((phrase) => foldedUser.includes(phrase))
      );
    }
  }
  return {
    [`${label}_assistant_twin`]: hits(counters.assistant),
    [`${label}_subject_topic_twin`]: hits(counters.subject),
    [`${label}_incoming_twin`]: hits(counters.incoming),
    [`${label}_text_twin`]: hits(counters.text),
    [`${label}_plus_artifacts_train`]: hits(counters.plus),
    [`${label}_plus_artifacts_holdout`]: hits(holdoutPlus),
  };
};

const formatReport = (report: object) => JSON.stringify(report, null, 2);

const writeReport = Effect.fnUntraced(function* writeReport(
  path: string,
  report: object
) {
  const fs = yield* FileSystem.FileSystem;
  const json = formatReport(report);
  yield* fs.writeFileString(path, json);
  yield* Console.log(json);
  yield* Console.log(`wrote ${path}`);
});

export const auditCorpus = Effect.fnUntraced(function* auditCorpus(
  root: string,
  expectedSha: string
) {
  const fs = yield* FileSystem.FileSystem;
  const trainPath = `${root}/data/train.jsonl`;
  const validPath = `${root}/data/valid.jsonl`;
  const primaryPath = `${root}/evals/holdout.jsonl`;
  const secondaryPath = `${root}/evals/holdout-secondary-v4.jsonl`;
  const train = yield* readText(trainPath).pipe(
    Effect.flatMap((raw) => loadRows(exampleRow, raw, trainPath))
  );
  const valid = yield* readText(validPath).pipe(
    Effect.flatMap((raw) => loadRows(exampleRow, raw, validPath))
  );
  const bytes = yield* fs.readFile(primaryPath);
  const primary = yield* decodeText(bytes).pipe(
    Effect.flatMap((raw) => loadRows(holdoutRow, raw, primaryPath))
  );
  const actualSha = createHash("sha256").update(bytes).digest("hex");
  const examples = [...train, ...valid];
  const secondary = (yield* fs.exists(secondaryPath))
    ? yield* readText(secondaryPath).pipe(
        Effect.flatMap((raw) => loadRows(holdoutRow, raw, secondaryPath))
      )
    : undefined;
  /* oxlint-disable sort-keys -- Report key order is part of the legacy JSON format. */
  const checks = {
    primary_sha: {
      expected: expectedSha,
      actual: actualSha,
      pass: actualSha === expectedSha,
    },
    ...check("primary", primary, examples),
    ...(secondary
      ? check("secondary", secondary, examples)
      : { secondary: { pass: false, error: "secondary holdout missing" } }),
  };
  const pass = Object.values(checks).every((result) => result.pass);
  const report = {
    rows: {
      train: train.length,
      valid: valid.length,
      primary_holdout: primary.length,
      ...(secondary ? { secondary_holdout: secondary.length } : {}),
    },
    checks,
    overall: pass ? "PASS" : "FAIL",
  };
  /* oxlint-enable sort-keys */
  yield* writeReport(`${root}/evals/leak-check-v4.json`, report);
  return pass ? 0 : 1;
});

const isEntrypoint = (entry: string | undefined) => {
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === import.meta.filename;
  } catch {
    return false;
  }
};

if (isEntrypoint(process.argv[1])) {
  const command = Command.make("leak-check", {}, () =>
    Effect.gen(function* leakCheck() {
      const root = yield* corpusRoot;
      const code = yield* auditCorpus(root, frozenSha);
      yield* Effect.sync(() => {
        process.exitCode = code;
      });
    })
  ).pipe(
    Command.withDescription(
      "Audit training and validation rows against both frozen holdouts."
    )
  );
  NodeRuntime.runMain(
    Command.run(command, { version: "1.0.0" }).pipe(
      Effect.provide(NodeServices.layer)
    )
  );
}

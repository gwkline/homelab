import {
  prepareReview,
  prepareSyntheticReview,
  scoreReview,
} from "./ab-eval.ts";
import {
  loadConfig,
  loadKnowledgeConfig,
  loadSyntheticConfig,
} from "./config.ts";
import { ingestCorpus, readCorpus } from "./ingest.ts";
import { createKnowledgeClient } from "./knowledge-client.ts";
import { createChatClient } from "./llm-client.ts";
import { createRewriter } from "./rewrite.ts";
import { createRewriteServer } from "./server.ts";

// Review commands that need no Knowledge service or bearer.
const offlineReviews = new Map([
  [
    "ab-score",
    // @effect-diagnostics-next-line asyncFunction:off
    async (keyPath: string, votesPath: string) =>
      JSON.stringify(await scoreReview(keyPath, votesPath)),
  ],
  [
    "ab-synthetic",
    // @effect-diagnostics-next-line asyncFunction:off
    async (pairsPath: string, keyPath: string) => {
      const config = loadSyntheticConfig();
      const count = await prepareSyntheticReview(pairsPath, keyPath, config);
      return `Prepared ${count} blind pairs`;
    },
  ],
]);

// @effect-diagnostics-next-line asyncFunction:off
const main = async ([
  command = "serve",
  first,
  second,
  third,
  ...rest
]: string[]) => {
  if (command === "ingest" && first && !second) {
    const config = loadKnowledgeConfig();
    const knowledge = createKnowledgeClient(config);
    const records = await readCorpus(first);
    const result = await ingestCorpus(config, knowledge, records);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const offline = offlineReviews.get(command);
  if (offline && first && second && !third) {
    process.stdout.write(`${await offline(first, second)}\n`);
    return;
  }
  if (
    command === "ab-prepare" &&
    first &&
    second &&
    third &&
    rest.length === 0
  ) {
    const config = loadConfig();
    const rewrite = createRewriter(
      config,
      createKnowledgeClient(config),
      createChatClient(config)
    );
    const count = await prepareReview(first, second, third, rewrite);
    process.stdout.write(`Prepared ${count} blind pairs\n`);
    return;
  }
  if (command === "serve" && !first) {
    const config = loadConfig();
    const knowledge = createKnowledgeClient(config);
    const chat = createChatClient(config);
    const server = createRewriteServer({
      readToken: config.readToken,
      // @effect-diagnostics-next-line asyncFunction:off
      ready: async () => {
        const checks = await Promise.all([knowledge.ready(), chat.ready()]);
        return checks.every(Boolean);
      },
      rewrite: createRewriter(config, knowledge, chat),
    });
    server.on("error", () => {
      process.stderr.write("Could not listen for rewrite requests\n");
      process.exitCode = 1;
    });
    server.listen(config.port);
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      process.once(signal, () => server.close());
    }
    return;
  }
  throw new Error(
    "Usage: write-like-gavin [serve | ingest <corpus> | ab-prepare <cases.json> <pairs.json> <key.json> | ab-synthetic <pairs.json> <key.json> | ab-score <key.json> <votes.json>]"
  );
};

try {
  await main(process.argv.slice(2));
} catch {
  process.stderr.write(
    "Command failed; check the arguments, configuration and upstream availability (see README).\n"
  );
  process.exitCode = 1;
}

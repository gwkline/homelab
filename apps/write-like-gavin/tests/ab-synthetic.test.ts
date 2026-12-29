// @effect-diagnostics asyncFunction:off -- loopback HTTP and filesystem fixtures
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { json } from "node:stream/consumers";

import { afterEach, describe, expect, test } from "vitest";

import {
  finetunePrompt,
  prepareSyntheticPairs,
  prepareSyntheticReview,
  scoreReview,
} from "../src/ab-eval.ts";
import { SYNTHETIC_CASES, SYNTHETIC_EXEMPLARS } from "../src/ab-synthetic.ts";
import { loadSyntheticConfig } from "../src/config.ts";

const servers: Server[] = [];
const folders: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    )
  );
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { force: true, recursive: true }))
  );
});

const folder = async () => {
  const path = await mkdtemp(nodePath.join(tmpdir(), "write-like-ab-"));
  folders.push(path);
  return path;
};

const model = async (content: string) => {
  const requests: {
    authorization: string | undefined;
    body: unknown;
    path: string | undefined;
  }[] = [];
  const state = { status: 200 };
  const server = createServer((req, res) => {
    void (async () => {
      requests.push({
        authorization: req.headers.authorization,
        body: await json(req),
        path: req.url,
      });
      res.statusCode = state.status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    })();
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP port");
  }
  return { requests, state, url: `http://127.0.0.1:${address.port}` };
};

const setup = async (tunedContent = "tuned draft") => {
  const rag = await model("rag draft");
  const finetune = await model(tunedContent);
  const config = loadSyntheticConfig({
    CHAT_MODEL_BASE_URL: rag.url,
    FINETUNE_BASE_URL: finetune.url,
  });
  return { config, finetune, rag };
};

describe("synthetic fine-tune vs v1 RAG A/B", () => {
  test("needs no tokens and defaults both arms to local models", () => {
    expect(loadSyntheticConfig({})).toMatchObject({
      chatBaseUrl: "http://127.0.0.1:8080",
      finetuneBaseUrl: "http://127.0.0.1:8931",
      model: "qwen3:8b",
    });
  });

  test("sends the v1 rewrite prompt to one arm and a bare user turn to the fine-tune", async () => {
    const { config, finetune, rag } = await setup();
    await prepareSyntheticPairs(config);

    expect(finetune.requests).toEqual(
      SYNTHETIC_CASES.map(({ request }) => ({
        authorization: undefined,
        body: {
          messages: [{ content: finetunePrompt(request), role: "user" }],
        },
        path: "/v1/chat/completions",
      }))
    );
    expect(rag.requests).toEqual(
      SYNTHETIC_CASES.map(({ request }) => ({
        authorization: undefined,
        body: {
          messages: [
            { content: expect.any(String), role: "system" },
            {
              content: JSON.stringify({
                audience: request.audience,
                channel: request.channel,
                draft: "draft" in request ? request.draft : undefined,
                examples: SYNTHETIC_EXEMPLARS[request.channel],
                topic: "topic" in request ? request.topic : undefined,
              }),
              role: "user",
            },
          ],
          model: "qwen3:8b",
        },
        path: "/v1/chat/completions",
      }))
    );
  });

  test("names the channel in the fine-tune prompt", () => {
    expect(
      finetunePrompt({ audience: "Alex", channel: "text", topic: "lunch" })
    ).toBe("Write a text to Alex about lunch");
    expect(
      finetunePrompt({ audience: "Jo", channel: "email", draft: "Room?" })
    ).toBe('Write an email to Jo that says: "Room?"');
    expect(
      finetunePrompt({ audience: "readers", channel: "blog", topic: "desks" })
    ).toBe("Write a blog post about desks");
  });

  test("hides which arm is which until the votes are scored", async () => {
    const { config } = await setup();
    const dir = await folder();
    const pairsPath = nodePath.join(dir, "pairs.json");
    const keyPath = nodePath.join(dir, "key.json");
    const votesPath = nodePath.join(dir, "votes.json");

    expect(await prepareSyntheticReview(pairsPath, keyPath, config)).toBe(
      SYNTHETIC_CASES.length
    );
    const pairs = JSON.parse(await readFile(pairsPath, "utf-8"));
    const key: { finetune: "A" | "B"; id: string }[] = JSON.parse(
      await readFile(keyPath, "utf-8")
    );
    expect(pairs).toEqual(
      SYNTHETIC_CASES.map(({ id, request }, index) => ({
        A: key[index]?.finetune === "A" ? "tuned draft" : "rag draft",
        B: key[index]?.finetune === "B" ? "tuned draft" : "rag draft",
        id: expect.stringMatching(new RegExp(`^${id}-[0-9a-f]{8}$`, "u")),
        request,
      }))
    );
    expect(pairs.map(({ id }: { id: string }) => id)).toEqual(
      key.map(({ id }) => id)
    );

    const votes = key.map(({ finetune, id }, index) => {
      if (index === 0) {
        return { id, lightPass: false, preferred: "neither" };
      }
      if (index === 1) {
        return { id, lightPass: true, preferred: finetune === "A" ? "B" : "A" };
      }
      return { id, lightPass: index === 2, preferred: finetune };
    });
    await writeFile(votesPath, JSON.stringify(votes));
    expect(await scoreReview(keyPath, votesPath)).toEqual({
      finetune: SYNTHETIC_CASES.length - 2,
      finetuneLightPass: 1,
      neither: 1,
      rag: 1,
      ragLightPass: 1,
      total: SYNTHETIC_CASES.length,
    });
    await expect(prepareSyntheticPairs(config, () => 1)).resolves.toMatchObject(
      {
        key: SYNTHETIC_CASES.map(() => ({ finetune: "B" })),
      }
    );
    await expect(
      prepareSyntheticReview(pairsPath, keyPath, config)
    ).rejects.toThrow("EEXIST");
    await expect(
      prepareSyntheticReview(pairsPath, pairsPath, config)
    ).rejects.toThrow("separate files");
  });

  test("refuses votes cast on another run's pairs", async () => {
    const { config } = await setup();
    const dir = await folder();
    const keyPath = nodePath.join(dir, "key.json");
    const votesPath = nodePath.join(dir, "votes.json");
    await prepareSyntheticReview(
      nodePath.join(dir, "pairs.json"),
      keyPath,
      config
    );
    const other = await prepareSyntheticPairs(config);
    await writeFile(
      votesPath,
      JSON.stringify(
        other.pairs.map(({ id }) => ({ id, lightPass: true, preferred: "A" }))
      )
    );

    await expect(scoreReview(keyPath, votesPath)).rejects.toThrow(
      "every blinded pair"
    );
  });

  test.each(["finetune", "rag"] as const)(
    "writes nothing, rather than substituting the other arm, when %s fails",
    async (arm) => {
      const models = await setup();
      models[arm].state.status = 503;
      const dir = await folder();
      await expect(
        prepareSyntheticReview(
          nodePath.join(dir, "pairs.json"),
          nodePath.join(dir, "key.json"),
          models.config
        )
      ).rejects.toThrow();
      expect(await readdir(dir)).toEqual([]);
    }
  );

  test("rejects a blank fine-tune draft", async () => {
    const { config } = await setup("  ");
    await expect(prepareSyntheticPairs(config)).rejects.toThrow("blank draft");
  });
});

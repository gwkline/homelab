import type { ModelRequest } from "./contract.ts";
import { makeFakeAdapter } from "./fake.ts";

const prompt = (request: ModelRequest) => request.messages[0]?.content;

export const makeSyntheticFake = () =>
  makeFakeAdapter({
    delayMs: (request) => (prompt(request) === "synthetic: delay" ? 2000 : 0),
    respond: (request) => {
      switch (prompt(request)) {
        case "synthetic: malformed": {
          return { text: null };
        }
        case "synthetic: oversized": {
          return { finishReason: "length", text: "é".repeat(12_000) };
        }
        default: {
          return { finishReason: "stop", text: "cobalt-asteroid" };
        }
      }
    },
  });

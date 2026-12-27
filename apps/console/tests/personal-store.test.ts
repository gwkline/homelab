import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { PersonalDeskResponse, personalApi } from "@homelab/api/personal";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  app,
  fileSettings,
  fixtureItem,
  json,
  read,
  temporaryDirectory,
} from "./support/personal-app.ts";

it.effect(
  "writes only the dedicated file and retains records across instances",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const file = path.join(directory, "records.json");
      const config = fileSettings(file);
      const { request } = yield* app(config);
      expect(
        (yield* read(yield* request(personalApi.desk), PersonalDeskResponse))
          .state
      ).toBe("blank");
      expect(readdirSync(directory)).toEqual([]);
      const left = request(personalApi.items, json("POST", fixtureItem));
      const right = request(
        personalApi.items,
        json("POST", { ...fixtureItem, kind: "deadline" })
      );
      const responses = yield* Effect.all([left, right], { concurrency: 2 });
      expect(responses.map(({ status }) => status)).toEqual([201, 201]);
      expect(readdirSync(directory)).toEqual(["records.json"]);
      expect(statSync(file).mode.toString(8).slice(-3)).toBe("600");
      const reopened = yield* app(config);
      const records = yield* read(
        yield* reopened.request(personalApi.desk),
        PersonalDeskResponse
      );
      expect(records).toMatchObject({
        lifetime: "isolated-file",
        lifetimeNotice:
          "Isolated local file: items persist only in the configured personal store file.",
        state: "ready",
      });
      expect(records.items.map(({ kind }) => kind).toSorted()).toEqual([
        "deadline",
        "decision",
      ]);
    })
);

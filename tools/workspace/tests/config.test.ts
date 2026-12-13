import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { decodeSettings, DEFAULT_DATA_DIR } from "../src/config.ts";

it.effect("an empty environment is the documented default", () =>
  Effect.gen(function* empty() {
    const settings = yield* decodeSettings({});
    assert.equal(settings.dataDir, DEFAULT_DATA_DIR);
    assert.deepEqual(settings.repos, []);
    assert.isUndefined(settings.token);
    assert.isUndefined(settings.tokenFile);
    assert.isUndefined(settings.writerTokenFile);
  })
);

it.effect(
  "an empty DATA_DIR falls back to the default like ${DATA_DIR:-/data}",
  () =>
    Effect.gen(function* emptyDataDir() {
      const settings = yield* decodeSettings({ DATA_DIR: "" });
      assert.equal(settings.dataDir, DEFAULT_DATA_DIR);
    })
);

it.effect("empty token variables are absent, not empty strings", () =>
  Effect.gen(function* emptyTokens() {
    const settings = yield* decodeSettings({
      GITHUB_TOKEN: "",
      GITHUB_TOKEN_FILE: "",
      GITHUB_WRITER_TOKEN_FILE: "",
    });
    assert.isUndefined(settings.token);
    assert.isUndefined(settings.tokenFile);
    assert.isUndefined(settings.writerTokenFile);
  })
);

it.effect("WORKSPACE_REPOS is split on any whitespace, dropping empties", () =>
  Effect.gen(function* repos() {
    const settings = yield* decodeSettings({
      WORKSPACE_REPOS: "  https://a/one.git\thttps://a/two.git  ",
    });
    assert.deepEqual(settings.repos, [
      "https://a/one.git",
      "https://a/two.git",
    ]);
  })
);

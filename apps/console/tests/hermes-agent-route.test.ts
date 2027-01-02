import { randomUUID } from "node:crypto";

import { it } from "@effect/vitest";
import { agentPath, Conversation, Profiles } from "@homelab/api/hermes-agent";
import { Effect, Schema } from "effect";
import { expect } from "vitest";

import { makeAgentFixture } from "../server/src/hermes-agent-fixture.ts";
import { hermesAgentRoutes } from "../server/src/hermes-agent-route.ts";
import {
  json,
  other,
  owner,
  personalApp,
  read,
} from "./support/personal-app.ts";

const enabled = {
  CONSOLE_HERMES_AGENTS_ENABLED: "true",
  CONSOLE_HERMES_AGENTS_OWNER: "owner",
};
const profilesPath = "/api/hermes-agents/profiles";
const sendPath = `${agentPath}/send`;
const historyPath = `${agentPath}/history`;

it.effect("is disabled without opt-in or without a fixture adapter", () =>
  Effect.gen(function* () {
    for (const [routes, config] of [
      [hermesAgentRoutes(makeAgentFixture()), {}],
      [hermesAgentRoutes(), enabled],
      [
        hermesAgentRoutes(makeAgentFixture()),
        { ...enabled, CONSOLE_HERMES_AGENTS_OWNER: "" },
      ],
    ] as const) {
      const { request } = yield* personalApp(routes, config);
      expect(yield* read(yield* request(profilesPath), Profiles)).toEqual([]);
      expect((yield* request(sendPath, json("POST", {}))).status).toBe(503);
      expect((yield* request(historyPath, json("POST", {}))).status).toBe(503);
    }
  })
);

it.effect(
  "denies the operation before parsing it unless the request is from the named owner",
  () =>
    Effect.gen(function* () {
      const { request } = yield* personalApp(
        hermesAgentRoutes(makeAgentFixture()),
        enabled
      );
      for (const [login, site] of [
        [other, "same-origin"],
        [null, "same-origin"],
        [owner, "cross-site"],
      ] as const) {
        expect((yield* request(profilesPath, {}, login, site)).status).toBe(
          403
        );
        for (const path of [sendPath, historyPath]) {
          expect(
            (yield* request(path, json("POST", {}), login, site)).status
          ).toBe(403);
        }
      }
      expect(
        (yield* request(sendPath, json("POST", { profile: "work" }))).status
      ).toBe(400);
      const listing = yield* request(profilesPath);
      expect(listing.status).toBe(200);
      expect(yield* read(listing, Profiles)).toEqual([
        { available: true, backend: "fixture", profile: "default" },
        { available: true, backend: "fixture", profile: "homelab" },
      ]);
    })
);

it.effect(
  "resumes two turns on the same profile and replays a lost reply without adding a turn",
  () =>
    Effect.gen(function* () {
      const fixture = makeAgentFixture();
      const { observedLogs, request } = yield* personalApp(
        hermesAgentRoutes(fixture),
        enabled
      );
      const first = {
        profile: "default",
        requestId: randomUUID(),
        sessionId: null,
        text: "Synthetic first question",
      };
      const { sessionId } = yield* read(
        yield* request(sendPath, json("POST", first)),
        Conversation
      );
      const second = {
        ...first,
        sessionId,
        requestId: randomUUID(),
        text: "Synthetic follow-up",
      };
      yield* request(sendPath, json("POST", second));
      fixture.setAvailable("default", false);
      expect(yield* read(yield* request(profilesPath), Profiles)).toEqual([
        { available: false, backend: "fixture", profile: "default" },
        { available: true, backend: "fixture", profile: "homelab" },
      ]);
      expect((yield* request(sendPath, json("POST", second))).status).toBe(503);
      const history = (profile: string) =>
        request(historyPath, json("POST", { profile, sessionId }));
      expect((yield* history("default")).status).toBe(503);
      expect((yield* history("homelab")).status).toBe(404);
      const otherConversation = yield* read(
        yield* request(
          sendPath,
          json("POST", { ...first, profile: "homelab" })
        ),
        Conversation
      );
      expect(otherConversation.sessionId).not.toBe(sessionId);
      expect(otherConversation.turns).toEqual([
        { answer: "Synthetic homelab reply 1.", question: first.text },
      ]);
      fixture.setAvailable("default", true);
      const resumed = yield* read(yield* history("default"), Conversation);
      expect(resumed).toEqual({
        profile: "default",
        sessionId,
        turns: [
          { answer: "Synthetic default reply 1.", question: first.text },
          { answer: "Synthetic default reply 2.", question: second.text },
        ],
      });
      expect(
        yield* read(
          yield* request(sendPath, json("POST", second)),
          Conversation
        )
      ).toEqual(resumed);
      expect(
        (yield* request(
          sendPath,
          json("POST", { ...second, text: "Different" })
        )).status
      ).toBe(409);
      const logs = yield* Schema.encodeEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(observedLogs.mock.calls);
      expect(logs).not.toContain(first.text);
      expect(logs).not.toContain(second.text);
    })
);

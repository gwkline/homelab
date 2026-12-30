import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import {
  finishSend,
  initialAgentState,
  prepareSend,
  selectedAgent,
} from "../web/src/ask/agent-state.ts";

it("keeps the saved choice through missing profiles or an outage, but hides it when access is denied", () => {
  const profiles = [
    { available: false, backend: "fixture", profile: "default" },
    { available: true, backend: "fixture", profile: "homelab" },
  ] as const;
  expect(selectedAgent("default", profiles)).toBe("default");
  expect(selectedAgent("default", null)).toBe("default");
  expect(selectedAgent("default", profiles.slice(1))).toBe("default");
  expect(selectedAgent("default", [])).toBe("default");
  expect(selectedAgent("default", "denied")).toBeNull();
  expect(selectedAgent(null, profiles)).toBeNull();
});

it("guards an in-flight send and preserves its exact profile, session, and key when retrying", () => {
  const sessionId = randomUUID();
  const start = {
    ...initialAgentState(sessionId),
    draft: "  A sample question  ",
  };
  const sending = prepareSend(start, "default", false, randomUUID);
  const input = sending.pending?.input;
  const id = input?.requestId ?? "";
  expect(input).toMatchObject({
    profile: "default",
    sessionId,
    text: "A sample question",
  });
  expect(prepareSend(sending, "default", true, randomUUID)).toBe(sending);
  expect(prepareSend(sending, "default", false, randomUUID)).toBe(sending);
  expect(finishSend(sending, randomUUID(), 503)).toBe(sending);
  const offline = finishSend(sending, id, 503);
  expect(prepareSend(offline, "default", true, randomUUID).pending?.input).toBe(
    input
  );
  expect(
    prepareSend(finishSend(sending, id, 409), "default", true, randomUUID)
      .pending?.phase
  ).toBe("failed");
  const homelab = initialAgentState(null);
  expect(prepareSend(homelab, "homelab", false, randomUUID)).toBe(homelab);
  const conversation = {
    profile: "default",
    sessionId,
    turns: [{ answer: "Sample", question: "A sample question" }],
  } as const;
  const resumed = finishSend(sending, id, conversation);
  expect(initialAgentState(resumed.sessionId)).toMatchObject({
    sessionId,
    conversation: null,
  });
  expect(homelab).toMatchObject({ sessionId: null, conversation: null });
});

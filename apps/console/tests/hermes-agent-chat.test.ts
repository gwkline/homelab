import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import {
  canSendAgentDraft,
  changeAgentDraft,
  finishSend,
  initialAgentState,
  latestConversation,
  prepareSend,
  selectedAgent,
} from "../web/src/ask/agent-state.ts";

it("keeps a send snapshot until the matching history catches up, then shows appended turns", () => {
  const snapshot = {
    profile: "default",
    sessionId: randomUUID(),
    turns: [{ answer: "First reply", question: "First question" }],
  } as const;
  const caughtUp = { ...snapshot, turns: [...snapshot.turns] };
  const appended = {
    ...snapshot,
    turns: [
      ...snapshot.turns,
      { answer: "Second reply", question: "Second question" },
    ],
  };
  expect(latestConversation(snapshot, null)).toBe(snapshot);
  expect(latestConversation(snapshot, { ...snapshot, turns: [] })).toBe(
    snapshot
  );
  expect(latestConversation(snapshot, caughtUp)).toBe(caughtUp);
  expect(latestConversation(snapshot, appended)).toBe(appended);
  expect(latestConversation(null, appended)).toBe(appended);
  expect(
    latestConversation(snapshot, { ...appended, profile: "homelab" })
  ).toBe(snapshot);
  expect(
    latestConversation(snapshot, { ...appended, sessionId: randomUUID() })
  ).toBe(snapshot);
});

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
      .pending
  ).toBeNull();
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

it("restores a rejected draft, accepts a correction with a fresh key, and allows discard", () => {
  const original = {
    ...initialAgentState(null),
    draft: "  Rejected question  ",
  };
  const requestId = randomUUID();
  const correctedId = randomUUID();
  const sent = prepareSend(original, "default", false, () => requestId);
  const rejected = finishSend(sent, requestId, 400);
  expect(rejected.draft).toBe(original.draft);
  expect(rejected.pending).toBeNull();
  expect(canSendAgentDraft(rejected)).toBe(false);
  expect(prepareSend(rejected, "default", false, randomUUID)).toBe(rejected);
  expect(prepareSend(rejected, "default", true, randomUUID)).toBe(rejected);

  const corrected = changeAgentDraft(rejected, "Corrected question");
  expect(canSendAgentDraft(corrected)).toBe(true);
  const resent = prepareSend(corrected, "default", false, () => correctedId);
  expect(resent.pending?.input).toMatchObject({
    requestId: correctedId,
    text: "Corrected question",
  });
  expect(prepareSend(resent, "default", false, randomUUID)).toBe(resent);
  expect(finishSend(resent, requestId, 400)).toBe(resent);
  expect(changeAgentDraft(rejected, "")).toEqual(initialAgentState(null));
  expect(
    finishSend(changeAgentDraft(sent, "Next draft"), requestId, 400).draft
  ).toBe("Next draft");
});

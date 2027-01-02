import { maxAskText } from "@homelab/api/ask";
import { maxAgentText, Profile } from "@homelab/api/hermes-agent";
import type { Conversation } from "@homelab/api/hermes-agent";
import { PageHeader } from "@homelab/design/PageHeader";
import { Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Command, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { ActionControls } from "../action-controls.ts";
import { readQuery } from "../data/reading.ts";
import { readAgentChoice, SaveAgentChoice } from "./agent-choice.ts";
import { AgentHistory } from "./agent-history.ts";
import { AgentProfiles } from "./agent-profiles.ts";
import { SendToAgent } from "./agent-send.ts";
import {
  AgentState,
  changeAgentDraft,
  finishSend,
  initialAgentState,
  parseProfile,
  prepareSend,
  resolveRejectedDraft,
  selectedAgent,
} from "./agent-state.ts";
import { agentView } from "./agent-view.ts";
import { modelInventory } from "./ask-availability.ts";
import { AskHomelab, AskServices } from "./ask-command.ts";
import { ChatPicker, messages, modelKey } from "./ask-composer.ts";
import { localView, LocalModel } from "./ask-local-view.ts";
import { AskModelStatus } from "./ask-model-status.ts";
import { AskModels } from "./ask-models.ts";

import "./ask.css";

const Page = Html.component({
  children: ({ model }) => {
    const result = model.exchanges.at(-1)?.result;
    const action = result?._tag === "answered" ? result.proposal : null;
    return {
      action:
        action !== null &&
        Component.child(ActionControls, {
          props: { actions: [action], initial: null },
        }),
    };
  },
  message: messages,
  model: Schema.Struct({
    agentSelection: Schema.NullOr(Profile),
    agents: Schema.Struct({ default: AgentState, homelab: AgentState }),
    ...LocalModel.fields,
  }),
  name: "AskHomelab",
  queries: {
    agentHistory: {
      args: ({ model }) => {
        const profile = model.agentSelection;
        const sessionId = profile && model.agents[profile].sessionId;
        return {
          session: profile && sessionId ? { profile, sessionId } : null,
        };
      },
      query: AgentHistory,
    },
    agentProfiles: { args: () => ({}), query: AgentProfiles },
    models: { args: () => ({}), query: AskModels },
    status: { args: () => ({}), query: AskModelStatus },
  },
}).make({
  init: () => ({
    agentSelection: Option.getOrNull(parseProfile(readAgentChoice())),
    agents: {
      default: initialAgentState(readAgentChoice("default")),
      homelab: initialAgentState(readAgentChoice("homelab")),
    },
    draft: "",
    exchanges: [],
    expanded: true,
    selection: null,
  }),
  update: {
    AgentFinished: ($, { profile, requestId, result }) => {
      const state = $.model.agents[profile];
      const next = finishSend(state, requestId, result);
      const changed = $.evolve({
        agents: { ...$.model.agents, [profile]: next },
      });
      return next !== state &&
        next.sessionId &&
        next.sessionId !== state.sessionId
        ? changed.run(
            SaveAgentChoice.make({ slot: profile, value: next.sessionId }).pipe(
              Command.asNoop
            )
          )
        : changed;
    },
    AgentSend: ($, { profile, retry }) => {
      if (profile !== $.model.agentSelection) {
        return $.model;
      }
      const state = $.model.agents[profile];
      const next = prepareSend(state, profile, retry, () =>
        crypto.randomUUID()
      );
      if (next === state || next.pending === null) {
        return $.model;
      }
      const { input } = next.pending;
      const finished = (result: Conversation | number) =>
        messages.AgentFinished({ profile, requestId: input.requestId, result });
      return $.evolve({ agents: { ...$.model.agents, [profile]: next } }).run(
        SendToAgent.make(input).pipe(
          Command.match({ onFailure: finished, onSuccess: finished })
        )
      );
    },
    DraftChanged: ($, { profile, value }) => {
      const draft = value.slice(0, profile ? maxAgentText : maxAskText);
      return profile
        ? $.evolve({
            agents: {
              ...$.model.agents,
              [profile]: changeAgentDraft($.model.agents[profile], draft),
            },
          })
        : $.evolve({ draft });
    },
    Finished: ($, { result }) => {
      const last = $.model.exchanges.at(-1);
      return last?.result === null
        ? $.evolve({
            exchanges: [...$.model.exchanges.slice(0, -1), { ...last, result }],
          })
        : $.model;
    },
    ModelPicked: ($, { value }) => {
      const profile = Option.getOrNull(parseProfile(value));
      return $.evolve({
        agentSelection: profile,
        selection: profile ? $.model.selection : value,
      }).run(
        SaveAgentChoice.make({ value: profile ?? "" }).pipe(Command.asNoop)
      );
    },
    RejectedDraftResolved: ($, { profile, restore }) =>
      $.evolve({
        agents: {
          ...$.model.agents,
          [profile]: resolveRejectedDraft($.model.agents[profile], restore),
        },
      }),
    Submit: ($, { model, prompt, retry, source }) => {
      const { draft, exchanges } = $.model;
      const last = exchanges.at(-1);
      if (
        last?.result === null ||
        (retry && last?.result?._tag !== "unavailable")
      ) {
        return $.model;
      }
      const question = retry
        ? (last?.question ?? "")
        : (prompt ?? draft).trim();
      if (question === "") {
        return $.model;
      }
      const history = exchanges
        .filter((turn) => turn.result?._tag === "answered")
        .slice(-3)
        .flatMap((turn) =>
          turn.result?._tag === "answered"
            ? [
                { role: "user" as const, text: turn.question },
                { role: "assistant" as const, text: turn.result.answer },
              ]
            : []
        );
      return $.evolve({
        draft: retry || prompt !== undefined ? draft : "",
        exchanges: [
          ...(retry ? exchanges.slice(0, -1) : exchanges),
          { question, result: null },
        ],
      }).run(
        AskHomelab.make({ history, model, question, source }).pipe(
          Command.match({
            onFailure: () =>
              messages.Finished({ result: { _tag: "unavailable" } }),
            onSuccess: (result) => messages.Finished({ result }),
          })
        )
      );
    },
    ToggleExpanded: ($) => $.evolve({ expanded: !$.model.expanded }),
  },
  view: (h, model) => {
    const inventory = readQuery(h.queries.models);
    const { models, selected } = modelInventory(inventory, model.selection);
    const agents = readQuery(h.queries.agentProfiles);
    const agent = selectedAgent(model.agentSelection, agents.data);
    const profiles = agents.data === "denied" ? [] : agents.data;
    const profile = profiles?.find((entry) => entry.profile === agent);
    const picker = ChatPicker(
      h,
      models,
      agent ?? (selected && modelKey(selected)) ?? "local",
      profiles ?? [],
      agents.state === "live",
      profile ? null : agent
    );
    if (agent) {
      return profiles
        ? agentView(
            h,
            agent,
            model.agents[agent],
            readQuery(h.queries.agentHistory),
            picker,
            profile ? agents.state === "live" && profile.available : null,
            model.expanded
          )
        : h.div
            .class("ask-page")
            .children(
              PageHeader(h, { title: "Chat" }),
              h.p
                .attr("role", "status")
                .children(
                  agents.state === "down"
                    ? "Can’t check chat availability."
                    : "Checking chat availability…"
                )
            );
    }
    return localView(
      h,
      model,
      inventory,
      readQuery(h.queries.status),
      picker,
      Boolean(profiles?.length),
      () => h.children.action()
    );
  },
});

export const AskPageLive = Component.provide(Page, [
  AskServices,
  Layer.mergeAll(
    AgentProfiles.layer,
    AgentHistory.layer,
    SendToAgent.layer
  ).pipe(Layer.provide(FetchHttpClient.layer)),
  SaveAgentChoice.layer,
]);

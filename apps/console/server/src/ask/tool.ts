import type { Duration } from "effect";
import { Effect, Schema } from "effect";

export type ToolAccess = "read" | "mutate";

export interface ToolResult {
  readonly content: string;
  readonly ok: boolean;
}

export interface AgentTool {
  readonly access: ToolAccess;
  readonly description: string;
  readonly execute: (args: unknown) => Effect.Effect<ToolResult>;
  readonly name: string;
  readonly parameters: Record<string, unknown>;
  readonly timeout: Duration.Duration;
}

export interface ToolPolicy {
  readonly allowMutating: boolean;
}

export interface ToolStep {
  readonly name: string;
  readonly ok: boolean;
  readonly summary: string;
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const jsonResult = (
  value: unknown,
  ok = true
): Effect.Effect<ToolResult> =>
  encodeJson(value).pipe(
    Effect.map((content) => ({ content, ok })),
    Effect.orElseSucceed(() => ({
      content: "The tool result could not be encoded.",
      ok: false,
    }))
  );

export const textResult = (content: string, ok = true): ToolResult => ({
  content: content.slice(0, 8000),
  ok,
});

export const allowedTools = (
  tools: readonly AgentTool[],
  policy: ToolPolicy
): readonly AgentTool[] =>
  tools.filter((tool) => policy.allowMutating || tool.access === "read");

export const openaiTools = (tools: readonly AgentTool[]) =>
  tools.map((tool) => ({
    function: {
      description: tool.description,
      name: tool.name,
      parameters: tool.parameters,
    },
    type: "function" as const,
  }));

export const toolByName = (
  tools: readonly AgentTool[],
  name: string
): AgentTool | undefined => tools.find((tool) => tool.name === name);

export const summarizeStep = (name: string, result: ToolResult): ToolStep => ({
  name,
  ok: result.ok,
  summary: result.content.replaceAll(/\s+/gu, " ").trim().slice(0, 240),
});

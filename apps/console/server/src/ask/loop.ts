import type { Duration } from "effect";
import { Effect } from "effect";

import type { ModelReply } from "./decode.ts";
import { encodeToolArguments, parseCompletion } from "./openai.ts";
import type { ParsedToolCall } from "./openai.ts";
import type { AgentTool, ToolStep } from "./tool.ts";
import { summarizeStep, textResult, toolByName } from "./tool.ts";

export interface ChatMessage {
  readonly content: string;
  readonly role: "assistant" | "system" | "tool" | "user";
  readonly tool_call_id?: string;
  readonly tool_calls?: readonly {
    readonly function: { readonly arguments: string; readonly name: string };
    readonly id: string;
    readonly type: "function";
  }[];
}

export interface LoopLimits {
  readonly maxSteps: number;
  readonly stepTimeout: Duration.Input;
  readonly toolTimeout: Duration.Input;
}

export interface LoopSuccess {
  readonly reply: ModelReply;
  readonly steps: readonly ToolStep[];
}

export type Completer = (
  messages: readonly ChatMessage[],
  tools: readonly AgentTool[]
) => Effect.Effect<string | null>;

const runTool = (
  tools: readonly AgentTool[],
  call: ParsedToolCall,
  fallbackTimeout: Duration.Input
) =>
  Effect.gen(function* () {
    const tool = toolByName(tools, call.name);
    if (!tool) {
      return textResult(`Unknown tool: ${call.name}`, false);
    }
    if (call.arguments === null) {
      return textResult(
        `Tool ${call.name} received invalid JSON arguments.`,
        false
      );
    }
    return yield* tool.execute(call.arguments).pipe(
      Effect.timeoutOrElse({
        duration: tool.timeout ?? fallbackTimeout,
        orElse: () =>
          Effect.succeed(textResult(`Tool ${call.name} timed out.`, false)),
      }),
      Effect.orElseSucceed(() => textResult(`Tool ${call.name} failed.`, false))
    );
  });

const assistantToolMessage = (
  calls: readonly ParsedToolCall[]
): Effect.Effect<ChatMessage> =>
  Effect.forEach(calls, (call) =>
    encodeToolArguments(call.arguments ?? {}).pipe(
      Effect.map((args) => ({
        function: { arguments: args, name: call.name },
        id: call.id,
        type: "function" as const,
      }))
    )
  ).pipe(
    Effect.map((tool_calls) => ({
      content: "",
      role: "assistant" as const,
      tool_calls,
    }))
  );

export const runAgentLoop = Effect.fnUntraced(function* (
  complete: Completer,
  initial: readonly ChatMessage[],
  tools: readonly AgentTool[],
  limits: LoopLimits
) {
  const steps: ToolStep[] = [];
  const messages = [...initial];
  for (let step = 1; step <= limits.maxSteps; step += 1) {
    const raw = yield* complete(messages, tools).pipe(
      Effect.timeoutOrElse({
        duration: limits.stepTimeout,
        orElse: () => Effect.succeed(null),
      })
    );
    if (raw === null) {
      return null;
    }
    const turn = yield* parseCompletion(raw);
    if (turn._tag === "invalid") {
      return null;
    }
    if (turn._tag === "answer") {
      return { reply: turn.reply, steps } satisfies LoopSuccess;
    }
    if (step === limits.maxSteps) {
      return null;
    }
    const assistant = yield* assistantToolMessage(turn.calls);
    const results = yield* Effect.forEach(turn.calls, (call) =>
      runTool(tools, call, limits.toolTimeout).pipe(
        Effect.map((result) => ({ call, result }))
      )
    );
    for (const { call, result } of results) {
      steps.push(summarizeStep(call.name, result));
    }
    messages.push(assistant);
    for (const { call, result } of results) {
      messages.push({
        content: result.content,
        role: "tool",
        tool_call_id: call.id,
      });
    }
  }
  return null;
});

// Temporal
import { ApplicationFailure } from "@temporalio/common";

// OpenRouter
import OpenAI from "openai";
import type { ChatCompletionTool } from "openai/resources/chat/completions";

// Agent
import {
  type AssistantMessage,
  MAX_TOOL_CALLS,
  type Message,
} from "../../agent/types";

// Tools
import { getTimeDefinition } from "../../tools/get-time/get-time";
import { scheduleWakeUpDefinition } from "../../tools/schedule-wake-up/schedule-wake-up";
import { updateChatDefinition } from "../../tools/update-chat/update-chat";

// Constants
const webSearchDefinition = {
  type: "openrouter:web_search",
  parameters: { engine: "parallel", mode: "fast" },
} as unknown as ChatCompletionTool;

/**
 * createGenerate builds the generate activity, which asks the model for a reply.
 *
 * The model sees the chat so far, the tools it may call, and web search. A
 * usable reply finishes normally, has text or tool calls, and calls at most
 * MAX_TOOL_CALLS (50) tools. OpenRouter runs web searches itself with Parallel's Fast mode.
 *
 * @param client - The OpenRouter client.
 * @param model - The OpenRouter model ID, such as openai/gpt-6.2-sol.
 * @returns generate(messages), which resolves to the assistant's reply.
 * @throws ApplicationFailure when the reply is unusable or OpenRouter rejects
 *   the request. Client errors other than 408, 409, and 429 are not retried.
 */
export function createGenerate(client: OpenAI, model: string) {
  return async function generate(
    messages: Message[],
  ): Promise<AssistantMessage> {
    try {
      // Offer every tool the model may call, plus web search
      const response = await client.chat.completions.create({
        model,
        messages,
        tools: [
          getTimeDefinition,
          scheduleWakeUpDefinition,
          updateChatDefinition,
          webSearchDefinition,
        ],
      });

      // Reject truncated, empty, or oversized replies
      const choice = response.choices[0];
      const message = choice?.message;
      if (
        !message ||
        !["stop", "tool_calls"].includes(choice.finish_reason) ||
        (!message.content?.trim() && !message.tool_calls?.length) ||
        (message.tool_calls?.length ?? 0) > MAX_TOOL_CALLS ||
        message.tool_calls?.some((call) => call.type !== "function")
      ) {
        throw ApplicationFailure.nonRetryable(
          "Invalid or incomplete model response",
        );
      }
      return {
        role: "assistant",
        content: message.content,
        tool_calls: message.tool_calls?.filter(
          (call) => call.type === "function",
        ),
      };
    } catch (error) {
      // Retry timeouts, conflicts, rate limits, and server errors only
      if (error instanceof OpenAI.APIError) {
        const status = error.status;
        throw ApplicationFailure.create({
          message: `OpenRouter request failed (HTTP ${status ?? "unknown"})`,
          nonRetryable:
            status !== undefined &&
            status >= 400 &&
            status < 500 &&
            ![408, 409, 429].includes(status),
        });
      }
      throw error;
    }
  };
}

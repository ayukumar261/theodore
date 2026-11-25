// Temporal
import { ApplicationFailure } from "@temporalio/common";

// Database
import type { Database, Json } from "@repo/db";

// Agent
import type { AssistantMessage, ToolResult } from "../../agent/types";

/**
 * createUpdateTurn builds the updateTurn activity, which saves one model
 * response in its turn.
 *
 * The response becomes an assistant message at the given position: its text
 * first, then one tool part per call with that call's result. The workflow
 * calls it after the tools run, so every tool part is saved with its result.
 *
 * A response without tool calls is the model's last reply, so saving it also
 * completes the turn and bumps the chat's updatedAt, which orders the open
 * chats that Jev chooses from.
 *
 * @param db - The database that stores turns and messages.
 * @returns updateTurn(turnId, position, response, results), where results[i]
 *   is the result of response.tool_calls[i]. A retry saves nothing new.
 * @throws ApplicationFailure when the results do not match the tool calls.
 */
export function createUpdateTurn(db: Database) {
  return async function updateTurn(
    turnId: string,
    position: number,
    response: AssistantMessage,
    results: ToolResult[] = [],
  ): Promise<void> {
    // Require one result per tool call
    const calls = response.tool_calls ?? [];
    if (results.length !== calls.length) {
      throw ApplicationFailure.nonRetryable("Each tool call needs one result");
    }
    await db.transaction().execute(async (tx) => {
      // Save the message once; stop if an earlier attempt already saved it
      const message = await tx
        .insertInto("message")
        .values({ turnId, position, role: "assistant" })
        .onConflict((oc) => oc.columns(["turnId", "position"]).doNothing())
        .returning("id")
        .executeTakeFirst();
      if (!message) return;

      // Save the text first
      let partPosition = 0;
      if (response.content) {
        await tx
          .insertInto("part")
          .values({
            messageId: message.id,
            position: partPosition++,
            type: "text",
            text: response.content,
          })
          .execute();
      }

      // Save each tool call with its result; keep arguments that are not JSON
      // as a string
      for (const [index, call] of calls.entries()) {
        const result = results[index]!;
        let input: Json;
        try {
          input = JSON.parse(call.function.arguments) as Json;
        } catch {
          input = call.function.arguments;
        }
        await tx
          .insertInto("part")
          .values({
            messageId: message.id,
            position: partPosition++,
            type: "tool",
            toolName: call.function.name,
            toolCallId: call.id,
            input: JSON.stringify(input),
            output: result.isError ? null : JSON.stringify(result.content),
            errorText: result.isError ? result.content : null,
          })
          .execute();
      }

      // Complete the turn with the model's last reply
      if (calls.length === 0) {
        const turn = await tx
          .updateTable("turn")
          .set({ status: "completed", completedAt: new Date() })
          .where("id", "=", turnId)
          .returning("chatId")
          .executeTakeFirstOrThrow();
        await tx
          .updateTable("chat")
          .set({ updatedAt: new Date() })
          .where("id", "=", turn.chatId)
          .execute();
      }
    });
  };
}

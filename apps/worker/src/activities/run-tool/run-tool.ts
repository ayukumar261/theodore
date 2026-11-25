// Database
import type { Database } from "@repo/db";

// Agent
import type { ToolCall, ToolResult } from "../../agent/types";

// Tools
import { getTime } from "../../tools/get-time/get-time";
import { createUpdateChat } from "../../tools/update-chat/update-chat";

/**
 * createRunTool builds the runTool activity, which runs a tool by name.
 *
 * Temporal records each result, so replaying the workflow does not run the
 * tool again. schedule_wake_up is not listed here: it changes the
 * conversation's wake-ups, so the workflow runs it itself. To add a tool,
 * register it here and give its definition to the model in generate.ts.
 *
 * @param db - The database, for tools that change chats.
 * @returns runTool(call, chatId), which resolves to the tool's result. The
 *   workflow supplies chatId, so the model cannot touch another chat.
 */
export function createRunTool(db: Database) {
  // Look up each tool by the name the model calls it
  const tools = new Map<
    string,
    (call: ToolCall, chatId: string) => Promise<ToolResult>
  >([
    ["get_time", getTime],
    ["update_chat", createUpdateChat(db)],
  ]);

  return async function runTool(
    call: ToolCall,
    chatId: string,
  ): Promise<ToolResult> {
    // Tell the model about an unknown tool instead of failing the turn
    const tool = tools.get(call.function.name);
    if (!tool) {
      return { content: `Unknown tool: ${call.function.name}`, isError: true };
    }
    return tool(call, chatId);
  };
}

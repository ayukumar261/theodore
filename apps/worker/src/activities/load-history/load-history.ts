// Database
import type { Database } from "@repo/db";

// Agent
import type { Message, ToolCall } from "../../agent/types";

/**
 * createLoadHistory builds the loadHistory activity, which rebuilds a chat as
 * model messages.
 *
 * It loads every turn of the chat in order. Each assistant message with tool
 * calls is followed by one tool message per result, as the OpenAI format
 * requires. Past wake-up instructions are left out; the workflow adds the
 * current one itself.
 *
 * @param db - The database that stores the chat's messages.
 * @returns loadHistory(chatId), which resolves to the chat's messages, oldest
 *   first.
 */
export function createLoadHistory(db: Database) {
  return async function loadHistory(chatId: string): Promise<Message[]> {
    // Load every part of every message in the chat, in order
    const rows = await db
      .selectFrom("message")
      .innerJoin("turn", "turn.id", "message.turnId")
      .innerJoin("part", "part.messageId", "message.id")
      .select([
        "message.id as messageId",
        "message.role",
        "message.metadata",
        "part.type",
        "part.text",
        "part.toolName",
        "part.toolCallId",
        "part.input",
        "part.output",
        "part.errorText",
      ])
      .where("turn.chatId", "=", chatId)
      .orderBy("turn.position")
      .orderBy("message.position")
      .orderBy("part.position")
      .execute();

    // Group the parts by message
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = groups.get(row.messageId) ?? [];
      group.push(row);
      groups.set(row.messageId, group);
    }

    const messages: Message[] = [];
    for (const parts of groups.values()) {
      const role = parts[0]!.role;
      const metadata = parts[0]!.metadata;
      // Skip past wake-up instructions; each one applies to its own turn only
      if (
        role === "system" &&
        metadata &&
        typeof metadata === "object" &&
        !Array.isArray(metadata) &&
        metadata.kind === "wake-up"
      )
        continue;

      // Join the text parts into the message's content
      const content = parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("");
      if (role !== "assistant") {
        messages.push({ role, content });
        continue;
      }

      // Rebuild the assistant's tool calls from its tool parts
      const tools = parts.filter((p) => p.type === "tool");
      messages.push({
        role,
        content: content || null,
        ...(tools.length
          ? {
              tool_calls: tools.map((part): ToolCall => ({
                id: part.toolCallId!,
                type: "function",
                function: {
                  name: part.toolName!,
                  arguments: JSON.stringify(part.input),
                },
              })),
            }
          : {}),
      });

      // Follow the calls with their results, or their errors
      for (const part of tools) {
        messages.push({
          role: "tool",
          tool_call_id: part.toolCallId!,
          content:
            part.errorText ??
            (typeof part.output === "string"
              ? part.output
              : JSON.stringify(part.output)),
        });
      }
    }
    return messages;
  };
}

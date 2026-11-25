// Database
import type { Database } from "@repo/db";

// Zod
import { z } from "zod";

// Agent
import type { ToolCall, ToolResult } from "../../agent/types";

// Constants
const detailsSchema = z.strictObject({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(1000),
});

/** updateChatDefinition describes the update_chat tool to the model. */
export const updateChatDefinition = {
  type: "function" as const,
  function: {
    name: "update_chat",
    description:
      "Set the current conversation's title and description. Give a new conversation a short, descriptive title and a brief description of its topic and purpose. Revise these when the topic develops so future messages can be routed here accurately.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "A concise title for this conversation.",
          minLength: 1,
          maxLength: 100,
        },
        description: {
          type: "string",
          description: "One or two sentences describing the topic and purpose.",
          minLength: 1,
          maxLength: 1000,
        },
      },
      required: ["title", "description"],
      additionalProperties: false,
    },
  },
};

/**
 * createUpdateChat builds the update_chat tool, which renames the current chat.
 *
 * Jev reads each chat's title and description when routing new texts, so the
 * model keeps them current as the topic develops.
 *
 * @param db - The database that stores chats.
 * @returns updateChat(call, chatId), which resolves to the saved title and
 *   description, or an error the model can read.
 */
export function createUpdateChat(db: Database) {
  return async function updateChat(
    call: ToolCall,
    chatId: string,
  ): Promise<ToolResult> {
    // Check the arguments before touching the database
    let details: z.infer<typeof detailsSchema>;
    try {
      if (call.function.name !== "update_chat") throw new Error("Unknown tool");
      details = detailsSchema.parse(JSON.parse(call.function.arguments));
    } catch {
      return {
        content:
          "update_chat requires only a non-empty title (up to 100 characters) and description (up to 1000 characters).",
        isError: true,
      };
    }

    // Update only the current chat, which the workflow supplies. Repeating
    // this is safe, and database errors propagate so Temporal retries them
    const chat = await db
      .updateTable("chat")
      .set(details)
      .where("id", "=", chatId)
      .where("inactiveAt", "is", null)
      .returning(["title", "description"])
      .executeTakeFirst();
    if (!chat) {
      return {
        content: "This conversation is inactive or does not exist.",
        isError: true,
      };
    }
    return { content: JSON.stringify(chat), isError: false };
  };
}

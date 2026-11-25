// Database
import type { Database } from "@repo/db";

/**
 * createCloseChat builds the closeChat activity, which marks a chat inactive.
 *
 * The conversation workflow calls it after 30 days without activity. An
 * inactive chat is left out of routing and accepts no new turns, but its
 * history stays in the database. Closing a chat again keeps the first time.
 *
 * @param db - The database that stores chats.
 * @returns closeChat(chatId), which sets the chat's inactiveAt.
 */
export function createCloseChat(db: Database) {
  return async function closeChat(chatId: string): Promise<void> {
    // Keep the first closing time when the chat is already closed
    await db
      .updateTable("chat")
      .set({ inactiveAt: new Date() })
      .where("id", "=", chatId)
      .where("inactiveAt", "is", null)
      .execute();
  };
}

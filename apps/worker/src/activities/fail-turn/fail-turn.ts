// Database
import type { Database } from "@repo/db";

/**
 * createFailTurn builds the failTurn activity, which marks a turn failed.
 *
 * A successful turn needs no separate step: updateTurn completes it when it
 * saves the model's last reply. This also bumps the chat's updatedAt, which
 * orders the open chats that Jev chooses from.
 *
 * @param db - The database that stores turns.
 * @returns failTurn(turnId), which saves the failure and its time.
 * @throws Error when the turn does not exist.
 */
export function createFailTurn(db: Database) {
  return async function failTurn(turnId: string): Promise<void> {
    // Save the failure and bump the chat together
    await db.transaction().execute(async (tx) => {
      const turn = await tx
        .updateTable("turn")
        .set({ status: "failed", completedAt: new Date() })
        .where("id", "=", turnId)
        .returning("chatId")
        .executeTakeFirstOrThrow();
      await tx
        .updateTable("chat")
        .set({ updatedAt: new Date() })
        .where("id", "=", turn.chatId)
        .execute();
    });
  };
}

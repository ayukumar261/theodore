// Temporal
import { ApplicationFailure } from "@temporalio/common";

// Database
import type { Database } from "@repo/db";

// Agent
import type { TurnInput } from "../../agent/types";

/**
 * createBeginTurn builds the beginTurn activity, which saves the start of a turn.
 *
 * In one transaction, beginTurn saves the turn and its first message: the
 * user's text, or a wake-up instruction stored as a system message. The turn
 * ID is the input ID, so a repeated input finds its turn instead of adding one.
 *
 * @param db - The database that stores chats and turns.
 * @returns beginTurn(chatId, input), which resolves to true when the turn
 *   should run (it is new or was interrupted) and false when it already ended.
 * @throws ApplicationFailure when the chat is inactive or the input ID
 *   belongs to another chat.
 */
export function createBeginTurn(db: Database) {
  return async function beginTurn(
    chatId: string,
    input: TurnInput,
  ): Promise<boolean> {
    return db.transaction().execute(async (tx) => {
      // Create the chat on first use, then lock it so turn positions stay in order
      await tx
        .insertInto("chat")
        .values({ id: chatId })
        .onConflict((oc) => oc.column("id").doNothing())
        .execute();
      const chat = await tx
        .selectFrom("chat")
        .select(["id", "inactiveAt"])
        .where("id", "=", chatId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (chat.inactiveAt) {
        throw ApplicationFailure.nonRetryable("This conversation is inactive");
      }

      // Reuse the turn when this input arrived before
      const existing = await tx
        .selectFrom("turn")
        .selectAll()
        .where("id", "=", input.id)
        .executeTakeFirst();
      if (existing) {
        if (existing.chatId !== chatId) {
          throw ApplicationFailure.nonRetryable(
            "Message ID belongs to another chat",
          );
        }
        return existing.status === "in-progress";
      }

      // Number the new turn after the chat's last one
      const last = await tx
        .selectFrom("turn")
        .select("position")
        .where("chatId", "=", chatId)
        .orderBy("position", "desc")
        .executeTakeFirst();
      await tx
        .insertInto("turn")
        .values({
          id: input.id,
          chatId,
          position: (last?.position ?? -1) + 1,
        })
        .execute();

      // Save the input as message 0 of the turn
      const message = await tx
        .insertInto("message")
        .values({
          turnId: input.id,
          position: 0,
          role: "instruction" in input ? "system" : "user",
          metadata: "instruction" in input ? { kind: "wake-up" } : null,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .insertInto("part")
        .values({
          messageId: message.id,
          position: 0,
          type: "text",
          text: "instruction" in input ? input.instruction : input.text,
        })
        .execute();
      return true;
    });
  };
}

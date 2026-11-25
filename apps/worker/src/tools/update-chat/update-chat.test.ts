// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import { createDatabaseClient } from "../../clients/database/database";

// Agent
import type { ToolCall } from "../../agent/types";

// Tools
import { createUpdateChat } from "./update-chat";

// Constants
const DETAILS = { title: "Japan trip", description: "Plan dates for Tokyo." };

/**
 * call builds the model's update_chat call for the given arguments.
 *
 * @param args - The tool arguments, encoded as JSON.
 * @returns A tool call.
 */
function call(args: unknown): ToolCall {
  return {
    id: "update-1",
    type: "function",
    function: { name: "update_chat", arguments: JSON.stringify(args) },
  };
}

test("updates only the current chat and tolerates retries", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const otherId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "in", [chatId, otherId]).execute();
    await db.destroy();
  });

  // Create two chats
  await db
    .insertInto("chat")
    .values([{ id: chatId }, { id: otherId }])
    .execute();
  const before = await db
    .selectFrom("chat")
    .selectAll()
    .where("id", "=", otherId)
    .executeTakeFirstOrThrow();

  // Update one chat twice, as a retry would
  const updateChat = createUpdateChat(db);
  const first = await updateChat(call(DETAILS), chatId);
  assert.equal(first.isError, false);
  assert.deepEqual(JSON.parse(first.content), DETAILS);
  assert.deepEqual(await updateChat(call(DETAILS), chatId), first);

  // Only that chat changes
  assert.deepEqual(
    await db
      .selectFrom("chat")
      .select(["title", "description"])
      .where("id", "=", chatId)
      .executeTakeFirstOrThrow(),
    DETAILS,
  );
  assert.deepEqual(
    await db
      .selectFrom("chat")
      .selectAll()
      .where("id", "=", otherId)
      .executeTakeFirstOrThrow(),
    before,
  );
});

test("invalid arguments and inactive chats return errors without changing metadata", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });
  await db
    .insertInto("chat")
    .values({ id: chatId, ...DETAILS })
    .execute();
  const updateChat = createUpdateChat(db);

  // Every invalid argument is an error the model can read
  for (const args of [
    null,
    { title: "Only a title" },
    { ...DETAILS, title: "  " },
    { ...DETAILS, description: "  " },
    { ...DETAILS, title: "x".repeat(101) },
    { ...DETAILS, description: "x".repeat(1001) },
    { ...DETAILS, chatId: randomUUID() },
  ]) {
    assert.equal((await updateChat(call(args), chatId)).isError, true);
  }
  const invalidJson = call(DETAILS);
  invalidJson.function.arguments = "{";
  assert.equal((await updateChat(invalidJson, chatId)).isError, true);

  // A closed chat and an unknown chat cannot be updated
  await db
    .updateTable("chat")
    .set({ inactiveAt: new Date() })
    .where("id", "=", chatId)
    .execute();
  assert.equal(
    (
      await updateChat(
        call({ title: "Changed", description: "Changed" }),
        chatId,
      )
    ).isError,
    true,
  );
  assert.equal((await updateChat(call(DETAILS), randomUUID())).isError, true);

  // The title and description never changed
  assert.deepEqual(
    await db
      .selectFrom("chat")
      .select(["title", "description"])
      .where("id", "=", chatId)
      .executeTakeFirstOrThrow(),
    DETAILS,
  );
});

// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import { createDatabaseClient } from "../../clients/database/database";

// Activities
import { createBeginTurn } from "../begin-turn/begin-turn";
import { createLoadHistory } from "../load-history/load-history";
import { createCloseChat } from "./close-chat";

test("closes only the selected chat and preserves its details and history", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const otherId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "in", [chatId, otherId]).execute();
    await db.destroy();
  });

  // Create two chats, one with a turn
  await db
    .insertInto("chat")
    .values([
      {
        id: chatId,
        title: "Japan trip",
        description: "Plan a trip to Tokyo.",
      },
      { id: otherId },
    ])
    .execute();
  await createBeginTurn(db)(chatId, {
    id: randomUUID(),
    text: "Let's visit Tokyo.",
  });
  const before = await db
    .selectFrom("chat")
    .selectAll()
    .where("id", "=", chatId)
    .executeTakeFirstOrThrow();
  const history = await createLoadHistory(db)(chatId);
  const startedAt = new Date();

  // Close one chat
  await createCloseChat(db)(chatId);

  // Only its inactive time changes; the other chat stays open
  const closed = await db
    .selectFrom("chat")
    .selectAll()
    .where("id", "=", chatId)
    .executeTakeFirstOrThrow();
  assert.ok(closed.inactiveAt);
  assert.ok(closed.inactiveAt >= startedAt && closed.inactiveAt <= new Date());
  assert.deepEqual(closed, { ...before, inactiveAt: closed.inactiveAt });
  assert.deepEqual(await createLoadHistory(db)(chatId), history);
  const other = await db
    .selectFrom("chat")
    .select("inactiveAt")
    .where("id", "=", otherId)
    .executeTakeFirstOrThrow();
  assert.equal(other.inactiveAt, null);
});

test("repeated closure keeps the original timestamp; missing chats are a no-op", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const missingId = randomUUID();
  const inactiveAt = new Date("2020-01-01T00:00:00Z");
  t.after(async () => {
    await db
      .deleteFrom("chat")
      .where("id", "in", [chatId, missingId])
      .execute();
    await db.destroy();
  });

  // Close a closed chat twice, and a chat that does not exist
  await db.insertInto("chat").values({ id: chatId, inactiveAt }).execute();
  const closeChat = createCloseChat(db);
  await closeChat(chatId);
  await closeChat(chatId);
  await closeChat(missingId);

  // The first closing time stays, and no chat is created
  assert.deepEqual(
    await db
      .selectFrom("chat")
      .select(["id", "inactiveAt"])
      .where("id", "in", [chatId, missingId])
      .execute(),
    [{ id: chatId, inactiveAt }],
  );
});

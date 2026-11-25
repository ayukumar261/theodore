// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import { createDatabaseClient } from "../../clients/database/database";

// Activities
import { createFailTurn } from "./fail-turn";

test("records a failed turn and bumps the chat's updated time", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const turnId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Fail a turn in a chat that was last updated long ago
  await db
    .insertInto("chat")
    .values({ id: chatId, updatedAt: new Date("2020-01-01T00:00:00Z") })
    .execute();
  await db
    .insertInto("turn")
    .values({ id: turnId, chatId, position: 0 })
    .execute();
  const before = new Date();
  await createFailTurn(db)(turnId);

  // The turn is failed with a completion time, and the chat is bumped
  const turn = await db
    .selectFrom("turn")
    .select(["status", "completedAt"])
    .where("id", "=", turnId)
    .executeTakeFirstOrThrow();
  assert.equal(turn.status, "failed");
  assert.ok(turn.completedAt && turn.completedAt >= before);
  const chat = await db
    .selectFrom("chat")
    .select("updatedAt")
    .where("id", "=", chatId)
    .executeTakeFirstOrThrow();
  assert.ok(chat.updatedAt >= before);
});

test("failing an unknown turn throws", async (t) => {
  const db = createDatabaseClient();
  t.after(() => db.destroy());

  // There is no turn to mark failed
  await assert.rejects(createFailTurn(db)(randomUUID()));
});

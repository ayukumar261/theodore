// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Temporal
import { ApplicationFailure } from "@temporalio/common";

// Database
import type { Database } from "@repo/db";
import { createDatabaseClient } from "../../clients/database/database";

// Activities
import { createBeginTurn } from "./begin-turn";

/**
 * readTurn loads a turn with each of its messages and parts, one row per part.
 *
 * @param db - The test database.
 * @param turnId - The turn to load.
 * @returns The turn's rows, in no particular order.
 */
function readTurn(db: Database, turnId: string) {
  return db
    .selectFrom("turn")
    .innerJoin("message", "message.turnId", "turn.id")
    .innerJoin("part", "part.messageId", "message.id")
    .select([
      "turn.chatId",
      "turn.position as turnPosition",
      "turn.status",
      "message.position as messagePosition",
      "message.role",
      "message.metadata",
      "part.position as partPosition",
      "part.type",
      "part.text",
    ])
    .where("turn.id", "=", turnId)
    .execute();
}

test("creates the chat and numbers each new turn with its user message", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Begin two turns in a chat that does not exist yet
  const beginTurn = createBeginTurn(db);
  assert.equal(
    await beginTurn(chatId, { id: first, text: "What time is it in Tokyo?" }),
    true,
  );
  assert.equal(
    await beginTurn(chatId, { id: second, text: "And in Los Angeles?" }),
    true,
  );

  // Each turn starts with its user message, numbered in order
  assert.deepEqual(await readTurn(db, first), [
    {
      chatId,
      turnPosition: 0,
      status: "in-progress",
      messagePosition: 0,
      role: "user",
      metadata: null,
      partPosition: 0,
      type: "text",
      text: "What time is it in Tokyo?",
    },
  ]);
  const [next] = await readTurn(db, second);
  assert.equal(next?.turnPosition, 1);
  assert.equal(next?.text, "And in Los Angeles?");
});

test("wake-ups are stored as system messages marked as wake-ups", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const id = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Begin a turn from a wake-up instruction
  assert.equal(
    await createBeginTurn(db)(chatId, { id, instruction: "Check in." }),
    true,
  );

  // The instruction is a system message with wake-up metadata
  const [row] = await readTurn(db, id);
  assert.equal(row?.role, "system");
  assert.deepEqual(row?.metadata, { kind: "wake-up" });
  assert.equal(row?.text, "Check in.");
});

test("a repeated input reuses its turn and is not rerun once finished", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const id = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Resubmit an input while its turn is still in progress
  const beginTurn = createBeginTurn(db);
  assert.equal(await beginTurn(chatId, { id, text: "Hello" }), true);
  assert.equal(await beginTurn(chatId, { id, text: "Hello" }), true);
  assert.equal((await readTurn(db, id)).length, 1);

  // Resubmit it after the turn completes
  await db
    .updateTable("turn")
    .set({ status: "completed" })
    .where("id", "=", id)
    .execute();
  assert.equal(await beginTurn(chatId, { id, text: "Hello" }), false);
  assert.equal((await readTurn(db, id)).length, 1);
});

test("a turn ID from another chat fails without retrying", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const otherChatId = randomUUID();
  const id = randomUUID();
  t.after(async () => {
    await db
      .deleteFrom("chat")
      .where("id", "in", [chatId, otherChatId])
      .execute();
    await db.destroy();
  });

  // Begin the turn, then reuse its ID in another chat
  const beginTurn = createBeginTurn(db);
  await beginTurn(chatId, { id, text: "Hello" });
  await assert.rejects(
    beginTurn(otherChatId, { id, text: "Hello" }),
    (error: unknown) => {
      assert.ok(error instanceof ApplicationFailure && error.nonRetryable);
      return true;
    },
  );

  // The rejected call rolls back, so the other chat is never created
  assert.equal(
    await db
      .selectFrom("chat")
      .select("id")
      .where("id", "=", otherChatId)
      .executeTakeFirst(),
    undefined,
  );
});

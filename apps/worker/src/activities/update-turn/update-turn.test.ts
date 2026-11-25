// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import type { Database } from "@repo/db";
import { createDatabaseClient } from "../../clients/database/database";

// Activities
import { createUpdateTurn } from "./update-turn";

/**
 * createTurn creates a chat with one in-progress turn.
 *
 * @param db - The test database.
 * @param chatId - The ID of the chat to create.
 * @returns The new turn's ID.
 */
async function createTurn(db: Database, chatId: string): Promise<string> {
  await db.insertInto("chat").values({ id: chatId }).execute();
  const turn = await db
    .insertInto("turn")
    .values({ chatId, position: 0 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return turn.id;
}

/**
 * readParts loads every part of a turn's messages.
 *
 * @param db - The test database.
 * @param turnId - The turn to load.
 * @returns One row per part, ordered by message and then part position.
 */
function readParts(db: Database, turnId: string) {
  return db
    .selectFrom("part")
    .innerJoin("message", "message.id", "part.messageId")
    .select([
      "message.position as message",
      "message.role",
      "part.position",
      "part.type",
      "part.text",
      "part.toolName",
      "part.toolCallId",
      "part.input",
      "part.output",
      "part.errorText",
    ])
    .where("message.turnId", "=", turnId)
    .orderBy("message.position")
    .orderBy("part.position")
    .execute();
}

test("saves the reply's text, then each tool call with its result", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Save a reply with text, one good tool call, and one failed tool call
  const turnId = await createTurn(db, chatId);
  const time = '{"timezone":"Asia/Tokyo","utc":"2026-11-15T00:00:00.000Z"}';
  await createUpdateTurn(db)(
    turnId,
    1,
    {
      role: "assistant",
      content: "Let me check.",
      tool_calls: [
        {
          id: "time-1",
          type: "function",
          function: {
            name: "get_time",
            arguments: '{"timezone":"Asia/Tokyo"}',
          },
        },
        {
          id: "time-2",
          type: "function",
          function: { name: "get_time", arguments: "not json" },
        },
      ],
    },
    [
      { content: time, isError: false },
      { content: "get_time failed: Invalid arguments", isError: true },
    ],
  );

  // The text comes first, then each call with its result or error. Arguments
  // that are not valid JSON are kept as a string
  const message = { message: 1, role: "assistant" };
  const tool = { type: "tool", text: null, toolName: "get_time" };
  assert.deepEqual(await readParts(db, turnId), [
    {
      ...message,
      position: 0,
      type: "text",
      text: "Let me check.",
      toolName: null,
      toolCallId: null,
      input: null,
      output: null,
      errorText: null,
    },
    {
      ...message,
      ...tool,
      position: 1,
      toolCallId: "time-1",
      input: { timezone: "Asia/Tokyo" },
      output: time,
      errorText: null,
    },
    {
      ...message,
      ...tool,
      position: 2,
      toolCallId: "time-2",
      input: "not json",
      output: null,
      errorText: "get_time failed: Invalid arguments",
    },
  ]);
});

test("a reply with only tool calls has no text part", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Save a reply without text
  const turnId = await createTurn(db, chatId);
  await createUpdateTurn(db)(
    turnId,
    1,
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "time-1",
          type: "function",
          function: { name: "get_time", arguments: '{"timezone":"UTC"}' },
        },
      ],
    },
    [{ content: "{}", isError: false }],
  );

  // Only the tool part is saved
  const parts = await readParts(db, turnId);
  assert.deepEqual(
    parts.map((part) => [part.position, part.type]),
    [[0, "tool"]],
  );
});

test("a retry does not add or change anything", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Save two replies at the same position
  const turnId = await createTurn(db, chatId);
  const updateTurn = createUpdateTurn(db);
  await updateTurn(turnId, 1, { role: "assistant", content: "First" });
  await updateTurn(turnId, 1, { role: "assistant", content: "Second" });

  // The first one stays
  const parts = await readParts(db, turnId);
  assert.deepEqual(
    parts.map((part) => [part.message, part.text]),
    [[1, "First"]],
  );
});

test("each tool call needs exactly one result", async (t) => {
  const db = createDatabaseClient();
  t.after(() => db.destroy());

  // A tool call without a result is rejected before anything is saved
  await assert.rejects(
    createUpdateTurn(db)(randomUUID(), 1, {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "time-1",
          type: "function",
          function: { name: "get_time", arguments: "{}" },
        },
      ],
    }),
    /Each tool call needs one result/,
  );
});

test("only the reply without tool calls completes the turn and bumps the chat", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", chatId).execute();
    await db.destroy();
  });

  // Start with a chat that was last updated long ago
  const turnId = await createTurn(db, chatId);
  await db
    .updateTable("chat")
    .set({ updatedAt: new Date("2020-01-01T00:00:00Z") })
    .where("id", "=", chatId)
    .execute();
  const readTurn = () =>
    db
      .selectFrom("turn")
      .select(["status", "completedAt"])
      .where("id", "=", turnId)
      .executeTakeFirstOrThrow();
  const updateTurn = createUpdateTurn(db);

  // A reply with a tool call leaves the turn in progress
  await updateTurn(
    turnId,
    1,
    {
      role: "assistant",
      content: "Let me check.",
      tool_calls: [
        {
          id: "time-1",
          type: "function",
          function: { name: "get_time", arguments: '{"timezone":"UTC"}' },
        },
      ],
    },
    [{ content: "{}", isError: false }],
  );
  assert.deepEqual(await readTurn(), {
    status: "in-progress",
    completedAt: null,
  });

  // A reply without tool calls completes the turn and bumps the chat
  const before = new Date();
  await updateTurn(turnId, 2, { role: "assistant", content: "It's noon." });
  const turn = await readTurn();
  assert.equal(turn.status, "completed");
  assert.ok(turn.completedAt && turn.completedAt >= before);
  const chat = await db
    .selectFrom("chat")
    .select("updatedAt")
    .where("id", "=", chatId)
    .executeTakeFirstOrThrow();
  assert.ok(chat.updatedAt >= before);
});

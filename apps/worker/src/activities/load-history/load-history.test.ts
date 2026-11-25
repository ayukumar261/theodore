// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import type { TurnStatus } from "@repo/db";
import { createDatabaseClient } from "../../clients/database/database";

// Activities
import { createLoadHistory } from "./load-history";

test("loads every turn in the current chat, in order, with tool results and errors", async (t) => {
  const db = createDatabaseClient();
  const chatId = randomUUID();
  const otherChatId = randomUUID();
  t.after(async () => {
    await db
      .deleteFrom("chat")
      .where("id", "in", [chatId, otherChatId])
      .execute();
    await db.destroy();
  });

  // Save 25 turns in reverse order, each starting with a user message
  const turns = Array.from({ length: 25 }, (_, position) => ({
    id: randomUUID(),
    chatId,
    position,
    status: (position === 0
      ? "failed"
      : position === 24
        ? "in-progress"
        : "completed") as TurnStatus,
  }));
  const users = turns.map((turn) => ({
    id: randomUUID(),
    turnId: turn.id,
    position: 0,
    role: "user" as const,
  }));
  await db.insertInto("chat").values({ id: chatId }).execute();
  await db
    .insertInto("turn")
    .values([...turns].reverse())
    .execute();
  await db
    .insertInto("message")
    .values([...users].reverse())
    .execute();
  await db
    .insertInto("part")
    .values(
      users.map((user, position) => ({
        messageId: user.id,
        position: 0,
        type: "text" as const,
        text: `input-${position}`,
      })),
    )
    .execute();

  // Give the first turn a reply with one tool result and one tool error
  const assistant = await db
    .insertInto("message")
    .values({
      turnId: turns[0]!.id,
      position: 1,
      role: "assistant",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const toolPart = {
    messageId: assistant.id,
    type: "tool" as const,
    toolName: "get_time",
    input: JSON.stringify({ timezone: "UTC" }),
  };
  await db
    .insertInto("part")
    .values([
      {
        ...toolPart,
        position: 0,
        toolCallId: "recorded",
        output: JSON.stringify("Recorded time"),
      },
      {
        ...toolPart,
        position: 1,
        toolCallId: "error",
        errorText: "Invalid timezone",
      },
    ])
    .execute();

  // Add a newer chat, which must not change which chat gets loaded
  await db.insertInto("chat").values({ id: otherChatId }).execute();
  const otherTurn = await db
    .insertInto("turn")
    .values({
      chatId: otherChatId,
      position: 0,
      status: "completed",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const otherMessage = await db
    .insertInto("message")
    .values({
      turnId: otherTurn.id,
      position: 0,
      role: "user",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("part")
    .values({
      messageId: otherMessage.id,
      position: 0,
      type: "text",
      text: "Another chat",
    })
    .execute();

  // Every turn of the chat loads in order, whatever its status
  const history = await createLoadHistory(db)(chatId);
  assert.deepEqual(
    history
      .filter((message) => message.role === "user")
      .map((message) => message.content),
    turns.map((turn) => `input-${turn.position}`),
  );

  // The reply's tool calls are followed by their result and error
  assert.deepEqual(history[1], {
    role: "assistant",
    content: null,
    tool_calls: ["recorded", "error"].map((id) => ({
      id,
      type: "function",
      function: { name: "get_time", arguments: '{"timezone":"UTC"}' },
    })),
  });
  assert.deepEqual(history.slice(2, 4), [
    { role: "tool", tool_call_id: "recorded", content: "Recorded time" },
    { role: "tool", tool_call_id: "error", content: "Invalid timezone" },
  ]);
  assert.deepEqual(history.at(-1), { role: "user", content: "input-24" });
});

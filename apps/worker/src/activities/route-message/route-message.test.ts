// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import { createDatabaseClient } from "../../clients/database/database";

// OpenRouter
import OpenAI from "openai";

// Activities
import { createBeginTurn } from "../begin-turn/begin-turn";
import { createUpdateTurn } from "../update-turn/update-turn";
import { createRouteMessage } from "./route-message";

test("Jev receives open topics and recent agent messages, and selects a supplied chat ID", async (t) => {
  const db = createDatabaseClient();
  const trip = randomUUID();
  const project = randomUUID();
  const inactive = randomUUID();
  const wakeId = randomUUID();
  t.after(async () => {
    await db
      .deleteFrom("chat")
      .where("id", "in", [trip, project, inactive])
      .execute();
    await db.destroy();
  });

  // Open two chats and close a third
  await db
    .insertInto("chat")
    .values([
      {
        id: trip,
        title: "Japan trip",
        description: "Choose dates for Tokyo.",
      },
      { id: project, title: "Theodore", description: "Build the assistant." },
      {
        id: inactive,
        title: "Old trip",
        description: "Archived",
        inactiveAt: new Date(),
      },
    ])
    .execute();

  // Give the trip chat an agent-initiated question
  await createBeginTurn(db)(trip, {
    id: wakeId,
    instruction: "Follow up on dates",
  });
  await createUpdateTurn(db)(wakeId, 1, {
    role: "assistant",
    content: "Shall I check flights tomorrow?",
  });

  // Check what Jev sees, then answer with the current choice
  let choice: string = trip;
  const client = new OpenAI({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (url, init) => {
      assert.equal(String(url), "https://openrouter.ai/api/alpha/decisions");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "typesafe/jev-1.14");
      assert.equal(body.questions.conversation.type, "choice");
      assert.equal(
        body.questions.conversation.criteria[trip],
        "Japan trip: Choose dates for Tokyo.",
      );
      assert.ok(body.questions.conversation.criteria[project]);
      assert.ok(body.questions.conversation.criteria.new);
      assert.equal(body.questions.conversation.criteria[inactive], undefined);
      const state = JSON.parse(body.state);
      assert.equal(
        state.openConversations.find((chat: { id: string }) => chat.id === trip)
          .description,
        "Choose dates for Tokyo.",
      );
      assert.equal(state.message, "Yes, tomorrow.");
      assert.ok(
        state.recentExchanges.some(
          (entry: { chatId: string; role: string; text: string }) =>
            entry.chatId === trip &&
            entry.role === "assistant" &&
            entry.text === "Shall I check flights tomorrow?",
        ),
      );
      return Response.json({
        answers: { conversation: { type: "choice", choice } },
      });
    },
  });

  // A short reply reaches the chat that asked the question
  const route = createRouteMessage(db, client, "typesafe/jev-1.14");
  const input = { id: randomUUID(), text: "Yes, tomorrow." };
  assert.deepEqual(await route(input), { chatId: trip, delivered: false });

  // A chat ID that Jev invents is rejected
  choice = "invented-chat";
  await assert.rejects(route(input), /unknown conversation/);
});

test("new conversation retries reuse their chat; already delivered inputs keep their original route", async (t) => {
  const db = createDatabaseClient();
  const id = randomUUID();
  t.after(async () => {
    await db.deleteFrom("chat").where("id", "=", id).execute();
    await db.destroy();
  });

  // Jev asks for a new chat, if any other chat is open
  let jevCalls = 0;
  const client = new OpenAI({
    apiKey: "test",
    fetch: async () => {
      jevCalls++;
      return Response.json({
        answers: { conversation: { type: "choice", choice: "new" } },
      });
    },
  });

  // Later attempts reuse the new chat without asking Jev again
  const route = createRouteMessage(db, client, "typesafe/jev-1.14");
  const input = { id, text: "Plan a new project" };
  assert.deepEqual(await route(input), { chatId: id, delivered: false });
  assert.deepEqual(await route(input), { chatId: id, delivered: false });

  // Once the input has a turn, it keeps that route
  await createBeginTurn(db)(id, input);
  assert.deepEqual(await route(input), { chatId: id, delivered: true });
  assert.ok(jevCalls <= 1);
  assert.equal(
    (await db.selectFrom("chat").select("id").where("id", "=", id).execute())
      .length,
    1,
  );
});

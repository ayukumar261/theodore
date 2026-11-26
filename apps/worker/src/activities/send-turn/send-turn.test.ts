// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";

// Temporal
import {
  Client,
  Connection,
  WorkflowExecutionAlreadyStartedError,
} from "@temporalio/client";

// Database
import { createDatabaseClient } from "../../clients/database/database";

// Agent
import { SUBMIT_TURN, TASK_QUEUE, type TurnInput } from "../../agent/types";

// Activities
import { createSendTurn } from "./send-turn";

/**
 * setup creates an open chat and a Temporal client that never connects.
 *
 * Each test mocks the client's workflow calls, so only Postgres is used.
 *
 * @param t - The test that deletes the chat and closes the clients when it ends.
 * @returns The database, the Temporal client, and the chat's ID.
 */
async function setup(t: TestContext) {
  const db = createDatabaseClient();
  const connection = Connection.lazy();
  const client = new Client({ connection });
  const chatId = randomUUID();
  t.after(async () => {
    try {
      await db.deleteFrom("chat").where("id", "=", chatId).execute();
    } finally {
      await db.destroy();
      await connection.close();
    }
  });
  await db.insertInto("chat").values({ id: chatId }).execute();
  return { db, client, chatId };
}

test("delivers messages and wake-ups with stable IDs to the chat's workflow", async (t) => {
  const { db, client, chatId } = await setup(t);
  const deliver = t.mock.method(
    client.workflow,
    "executeUpdateWithStart",
    async () => true,
  );
  const inputs: TurnInput[] = [
    { id: randomUUID(), text: "Hello" },
    { id: randomUUID(), instruction: "Check in about Tokyo." },
  ];

  for (const taskQueue of [undefined, "custom-queue"]) {
    const sendTurn = createSendTurn(db, client, taskQueue);
    for (const input of inputs) {
      // Send each input twice
      assert.equal(await sendTurn(chatId, input), true);
      assert.equal(await sendTurn(chatId, input), true);

      // Both calls use the input ID as the update ID
      const calls = deliver.mock.calls.slice(-2);
      for (const {
        arguments: [update, options],
      } of calls) {
        assert.equal(update, SUBMIT_TURN);
        assert.ok(options);
        assert.equal(options.updateId, input.id);
        assert.deepEqual(options.args, [input]);
        assert.equal(
          options.startWorkflowOperation.workflowTypeOrFunc,
          "conversation",
        );
        assert.deepEqual(options.startWorkflowOperation.options, {
          workflowId: `chat:${chatId}`,
          taskQueue: taskQueue ?? TASK_QUEUE,
          args: [chatId],
          workflowIdConflictPolicy: "USE_EXISTING",
          workflowIdReusePolicy: "REJECT_DUPLICATE",
        });
      }
    }
  }
  assert.equal(deliver.mock.callCount(), 8);
});

test("missing and inactive chats are rejected without calling Temporal", async (t) => {
  const { db, client, chatId } = await setup(t);
  const deliver = t.mock.method(
    client.workflow,
    "executeUpdateWithStart",
    async () => true,
  );

  // Close the chat
  await db
    .updateTable("chat")
    .set({ inactiveAt: new Date() })
    .where("id", "=", chatId)
    .execute();

  // Neither the closed chat nor an unknown chat reaches Temporal
  const sendTurn = createSendTurn(db, client);
  const input = { id: randomUUID(), text: "Hello" };
  assert.equal(await sendTurn(chatId, input), false);
  assert.equal(await sendTurn(randomUUID(), input), false);
  assert.equal(deliver.mock.callCount(), 0);
});

test("returns false when the conversation is closing or its workflow already finished", async (t) => {
  const { db, client, chatId } = await setup(t);
  const deliver = t.mock.method(
    client.workflow,
    "executeUpdateWithStart",
    async () => false,
  );
  const sendTurn = createSendTurn(db, client);
  const input = { id: randomUUID(), text: "Hello" };

  // The workflow refuses the input while closing
  assert.equal(await sendTurn(chatId, input), false);

  // The workflow already finished and cannot start again
  deliver.mock.mockImplementation(async () => {
    throw new WorkflowExecutionAlreadyStartedError(
      "This conversation already finished",
      `chat:${chatId}`,
      "conversation",
    );
  });
  assert.equal(await sendTurn(chatId, input), false);
  assert.equal(deliver.mock.callCount(), 2);
});

test("unexpected delivery failures propagate so Temporal can retry", async (t) => {
  const { db, client, chatId } = await setup(t);
  const failure = new Error("Temporal is unavailable");
  t.mock.method(client.workflow, "executeUpdateWithStart", async () => {
    throw failure;
  });

  // The original error reaches Temporal unchanged
  await assert.rejects(
    createSendTurn(db, client)(chatId, { id: randomUUID(), text: "Hello" }),
    (error: unknown) => error === failure,
  );
});

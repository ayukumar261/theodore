// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";

// Temporal
import {
  Client,
  Connection,
  WithStartWorkflowOperation,
} from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { NativeConnection, Worker } from "@temporalio/worker";

// Database
import { createDatabaseClient } from "../clients/database/database";

// OpenRouter
import OpenAI from "openai";

// Agent
import {
  type AssistantMessage,
  CONVERSATION_QUERY,
  type ConversationState,
  INACTIVITY_MS,
  MANAGE_WAKE_UP,
  MAX_TOOL_CALLS,
  type Message,
  SUBMIT_TURN,
} from "./types";

// Activities
import { createBeginTurn } from "../activities/begin-turn/begin-turn";
import { createCloseChat } from "../activities/close-chat/close-chat";
import { createFailTurn } from "../activities/fail-turn/fail-turn";
import { createLoadHistory } from "../activities/load-history/load-history";
import { planWakeUp } from "../activities/plan-wake-up/plan-wake-up";
import { createRouteMessage } from "../activities/route-message/route-message";
import { createRunTool } from "../activities/run-tool/run-tool";
import { createSendTurn } from "../activities/send-turn/send-turn";
import { createUpdateTurn } from "../activities/update-turn/update-turn";

/**
 * waitFor polls a condition every 20 ms.
 *
 * @param predicate - Resolves to true once the condition holds.
 * @throws Error when the condition does not hold within 30 seconds.
 */
async function waitFor(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await predicate())) {
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for workflow");
    await setTimeout(20);
  }
}

/**
 * waitForTurn waits until a turn finishes, and requires it to have completed.
 *
 * @param db - The test database.
 * @param turnId - The turn to wait for.
 * @throws AssertionError when the turn failed instead.
 */
async function waitForTurn(
  db: ReturnType<typeof createDatabaseClient>,
  turnId: string,
): Promise<void> {
  await waitFor(async () => {
    const turn = await db
      .selectFrom("turn")
      .select("status")
      .where("id", "=", turnId)
      .executeTakeFirst();
    if (!turn || turn.status === "in-progress") return false;
    assert.equal(turn.status, "completed", `Turn ${turnId} ${turn.status}`);
    return true;
  });
}

// Turns

test(
  "durable turns, tool history, duplicate inputs, retries, and worker restart",
  { timeout: 90_000 },
  async (t) => {
    const db = createDatabaseClient();
    const temporalAddress = process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233";
    const connection = await Connection.connect({ address: temporalAddress });
    const native = await NativeConnection.connect({ address: temporalAddress });
    const client = new Client({ connection });
    const chatId = randomUUID();
    const workflowId = `test:${chatId}`;
    const taskQueue = workflowId;
    const activities = {
      beginTurn: createBeginTurn(db),
      loadHistory: createLoadHistory(db),
      updateTurn: createUpdateTurn(db),
      failTurn: createFailTurn(db),
    };
    const runTool = createRunTool(db);
    const retried = new Set<string>();
    const histories: Message[][] = [];
    let toolExecutions = 0;
    let interrupted = false;

    /**
     * status reads a turn's status.
     *
     * @param id - The turn's ID.
     * @returns The status, or undefined before the turn begins.
     */
    async function status(id: string) {
      return (
        await db
          .selectFrom("turn")
          .select("status")
          .where("id", "=", id)
          .executeTakeFirst()
      )?.status;
    }
    /**
     * send submits a text to the conversation, starting it if needed.
     *
     * @param id - The input ID, which is also the update ID.
     * @param text - The user's text.
     */
    async function send(id: string, text: string) {
      await client.workflow.executeUpdateWithStart(SUBMIT_TURN, {
        updateId: id,
        args: [{ id, text }],
        startWorkflowOperation: new WithStartWorkflowOperation("conversation", {
          workflowId,
          taskQueue,
          args: [chatId],
          workflowIdConflictPolicy: "USE_EXISTING",
        }),
      });
    }
    const makeWorker = () =>
      Worker.create({
        connection: native,
        taskQueue,
        workflowsPath: require.resolve("./workflows"),
        maxCachedWorkflows: 0,
        activities: {
          ...activities,
          // Simulate a commit followed by a lost activity acknowledgement
          async updateTurn(...args: Parameters<typeof activities.updateTurn>) {
            await activities.updateTurn(...args);
            const key = `${args[0]}:${args[1]}`;
            if (!retried.has(key)) {
              retried.add(key);
              throw new Error("Retry after committed message");
            }
          },
          async runTool(...args: Parameters<typeof runTool>) {
            toolExecutions++;
            return runTool(...args);
          },
          async generate(messages: Message[]): Promise<AssistantMessage> {
            histories.push(messages);
            const user = messages.findLast(
              (message) => message.role === "user",
            )!;
            if (user.content === "fail")
              throw ApplicationFailure.nonRetryable("Test failure");
            if (user.content === "restart" && !interrupted) {
              interrupted = true;
              throw ApplicationFailure.create({
                message: "Restart during retry",
                nextRetryDelay: "5 seconds",
              });
            }
            if (user.content === "time" && messages.at(-1)?.role !== "tool") {
              return {
                role: "assistant",
                content: null,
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
                    id: "chat-1",
                    type: "function",
                    function: {
                      name: "update_chat",
                      arguments: JSON.stringify({
                        title: "Time in Tokyo",
                        description: "Check the current time in Japan.",
                      }),
                    },
                  },
                ],
              };
            }
            return { role: "assistant", content: `Reply to ${user.content}` };
          },
        },
      });

    t.after(async () => {
      await client.workflow
        .getHandle(workflowId)
        .terminate("Integration test cleanup")
        .catch(() => {});
      await db.deleteFrom("chat").where("id", "=", chatId).execute();
      await db.destroy();
      await native.close();
      await connection.close();
    });
    // Send a duplicated text, then stop the worker in the middle of a turn
    const first = randomUUID();
    const restart = randomUUID();
    const worker = await makeWorker();
    await worker.runUntil(async () => {
      await send(first, "time");
      await send(first, "time");
      await waitFor(async () => (await status(first)) === "completed");
      await send(restart, "restart");
      await waitFor(async () => interrupted);
    });
    assert.equal(await status(restart), "in-progress");

    // A new worker resumes that turn, then runs a failing and a later turn
    const failed = randomUUID();
    const followup = randomUUID();
    const replacement = await makeWorker();
    await replacement.runUntil(async () => {
      await send(first, "time");
      await send(failed, "fail");
      await send(followup, "followup");
      await waitFor(async () => (await status(followup)) === "completed");
    });

    // Each turn ran once and finished, and each tool ran once
    assert.equal(await status(restart), "completed");
    assert.equal(await status(failed), "failed");
    assert.equal(toolExecutions, 2);
    assert.deepEqual(
      await db
        .selectFrom("chat")
        .select(["title", "description"])
        .where("id", "=", chatId)
        .executeTakeFirstOrThrow(),
      {
        title: "Time in Tokyo",
        description: "Check the current time in Japan.",
      },
    );
    const turns = await db
      .selectFrom("turn")
      .selectAll()
      .where("chatId", "=", chatId)
      .orderBy("position")
      .execute();
    assert.deepEqual(
      turns.map((turn) => turn.id),
      [first, restart, failed, followup],
    );
    assert.ok(turns.every((turn) => turn.completedAt !== null));
    // The first turn saved its tool call with the result
    const firstMessages = await db
      .selectFrom("message")
      .selectAll()
      .where("turnId", "=", first)
      .execute();
    assert.equal(firstMessages.length, 3);
    const tool = await db
      .selectFrom("part")
      .selectAll()
      .where(
        "messageId",
        "in",
        firstMessages.map((message) => message.id),
      )
      .where("type", "=", "tool")
      .where("toolName", "=", "get_time")
      .executeTakeFirstOrThrow();
    assert.deepEqual(tool.input, { timezone: "Asia/Tokyo" });
    assert.equal(tool.errorText, null);
    assert.equal(JSON.parse(String(tool.output)).timezone, "Asia/Tokyo");
    // The last model call saw every earlier turn, including the failed one
    const lastHistory = histories.at(-1)!;
    assert.ok(
      lastHistory.some(
        (message) =>
          message.role === "tool" &&
          message.content.includes('"title":"Time in Tokyo"'),
      ),
    );
    assert.ok(
      lastHistory.some(
        (message) => message.role === "tool" && message.content === tool.output,
      ),
    );
    assert.ok(
      lastHistory.some(
        (message) =>
          message.role === "assistant" &&
          message.content === "Reply to restart",
      ),
    );
    assert.ok(
      lastHistory.some(
        (message) => message.role === "user" && message.content === "fail",
      ),
    );
  },
);

test(
  "a turn fails instead of running more than MAX_TOOL_CALLS tools",
  { timeout: 90_000 },
  async (t) => {
    const db = createDatabaseClient();
    const temporalAddress = process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233";
    const connection = await Connection.connect({ address: temporalAddress });
    const native = await NativeConnection.connect({ address: temporalAddress });
    const client = new Client({ connection });
    const chatId = randomUUID();
    const turnId = randomUUID();
    const workflowId = `test:${chatId}`;
    let modelCalls = 0;
    let toolExecutions = 0;
    t.after(async () => {
      await client.workflow
        .getHandle(workflowId)
        .terminate("Integration test cleanup")
        .catch(() => {});
      await db.deleteFrom("chat").where("id", "=", chatId).execute();
      await db.destroy();
      await native.close();
      await connection.close();
    });

    // The model asks for one more tool every time, so only the budget stops it
    const worker = await Worker.create({
      connection: native,
      taskQueue: workflowId,
      workflowsPath: require.resolve("./workflows"),
      activities: {
        beginTurn: createBeginTurn(db),
        loadHistory: createLoadHistory(db),
        updateTurn: createUpdateTurn(db),
        failTurn: createFailTurn(db),
        async runTool() {
          toolExecutions++;
          return { content: '{"ok":true}', isError: false };
        },
        async generate(): Promise<AssistantMessage> {
          modelCalls++;
          return {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: `time-${modelCalls}`,
                type: "function",
                function: { name: "get_time", arguments: '{"timezone":"UTC"}' },
              },
            ],
          };
        },
      },
    });
    await worker.runUntil(async () => {
      await client.workflow.executeUpdateWithStart(SUBMIT_TURN, {
        updateId: turnId,
        args: [{ id: turnId, text: "loop" }],
        startWorkflowOperation: new WithStartWorkflowOperation("conversation", {
          workflowId,
          taskQueue: workflowId,
          args: [chatId],
          workflowIdConflictPolicy: "USE_EXISTING",
        }),
      });
      await waitFor(
        async () =>
          (
            await db
              .selectFrom("turn")
              .select("status")
              .where("id", "=", turnId)
              .executeTakeFirst()
          )?.status === "failed",
      );
    });

    // Every tool in the budget ran; the reply that went over it did not
    assert.equal(toolExecutions, MAX_TOOL_CALLS);
    assert.equal(modelCalls, MAX_TOOL_CALLS + 1);
  },
);

// Routing (receive)

test(
  "a closing chat rejects new work; routing retries another chat and delivery retries do not duplicate turns",
  { timeout: 60_000 },
  async (t) => {
    const db = createDatabaseClient();
    const address = process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233";
    const connection = await Connection.connect({ address });
    const native = await NativeConnection.connect({ address });
    const client = new Client({ connection });
    const oldChat = randomUUID();
    const id = randomUUID();
    const taskQueue = `receive-test:${id}`;
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    let startedClosing!: () => void;
    const closing = new Promise<void>((resolve) => {
      startedClosing = resolve;
    });
    let routingCalls = 0;
    let dispatchAttempts = 0;
    const openrouter = new OpenAI({
      apiKey: "test",
      maxRetries: 0,
      fetch: async (_url, init) => {
        routingCalls++;
        const criteria = JSON.parse(String(init?.body)).questions.conversation
          .criteria;
        return Response.json({
          answers: {
            conversation: {
              type: "choice",
              choice: criteria[oldChat] ? oldChat : "new",
            },
          },
        });
      },
    });
    const dispatch = createSendTurn(db, client, taskQueue);
    const closeChat = createCloseChat(db);
    const worker = await Worker.create({
      connection: native,
      taskQueue,
      workflowsPath: require.resolve("./workflows"),
      activities: {
        beginTurn: createBeginTurn(db),
        failTurn: createFailTurn(db),
        loadHistory: createLoadHistory(db),
        updateTurn: createUpdateTurn(db),
        routeMessage: createRouteMessage(db, openrouter, "typesafe/jev-1.14"),
        planWakeUp,
        async generate() {
          return {
            role: "assistant",
            content: "Hello from the new conversation",
          };
        },
        async closeChat(chatId: string) {
          startedClosing();
          await closeGate;
          await closeChat(chatId);
        },
        async sendTurn(chatId: string, input: { id: string; text: string }) {
          const accepted = await dispatch(chatId, input);
          if (accepted && ++dispatchAttempts === 1)
            throw new Error("Lost delivery acknowledgement");
          return accepted;
        },
      },
    });
    t.after(async () => {
      releaseClose();
      for (const workflowId of [taskQueue, `chat:${oldChat}`, `chat:${id}`]) {
        await client.workflow
          .getHandle(workflowId)
          .terminate("Test cleanup")
          .catch(() => {});
      }
      await db.deleteFrom("chat").where("id", "in", [oldChat, id]).execute();
      await db.destroy();
      await native.close();
      await connection.close();
    });
    await db
      .insertInto("chat")
      .values({ id: oldChat, title: "Old topic" })
      .execute();
    await worker.runUntil(async () => {
      // Start an old chat that closes as soon as it runs
      const old = await client.workflow.start("conversation", {
        workflowId: `chat:${oldChat}`,
        taskQueue,
        args: [
          oldChat,
          {
            pending: [],
            wakeUps: [],
            lastActivityAt: Date.now() - INACTIVITY_MS - 1000,
          } satisfies ConversationState,
        ],
      });
      // A closing chat refuses new wake-ups
      await closing;
      await assert.rejects(
        old.executeUpdate(MANAGE_WAKE_UP, {
          args: [
            {
              action: "create",
              id: "too-late",
              instruction: "Check in",
              cron: "0 9 * * *",
            },
          ],
        }),
      );
      // Routing skips the closing chat and starts one turn, despite a lost
      // delivery acknowledgement
      const routed = await client.workflow.execute("receive", {
        workflowId: taskQueue,
        taskQueue,
        args: [{ id, text: "Continue our topic" }],
      });
      assert.equal(routed, id);
      await waitForTurn(db, id);
      assert.equal(dispatchAttempts, 2);
      assert.ok(routingCalls >= 1);
      assert.equal(
        (
          await db
            .selectFrom("turn")
            .select("id")
            .where("chatId", "=", id)
            .execute()
        ).length,
        1,
      );
      // The closed chat accepts nothing more
      releaseClose();
      await old.result();
      assert.equal(
        await dispatch(oldChat, { id: randomUUID(), text: "late" }),
        false,
      );
    });
  },
);

// Wake-ups and inactivity

test(
  "a distant wake-up keeps its chat open, speaks first, and restarts the 30-day clock",
  { timeout: 60_000 },
  async (t) => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const db = createDatabaseClient();
    const chatId = randomUUID();
    const taskQueue = `lifecycle:${chatId}`;
    const runTool = createRunTool(db);
    const histories: Message[][] = [];
    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    let toolStarted = false;
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: require.resolve("./workflows"),
      activities: {
        beginTurn: createBeginTurn(db),
        closeChat: createCloseChat(db),
        failTurn: createFailTurn(db),
        loadHistory: createLoadHistory(db),
        updateTurn: createUpdateTurn(db),
        planWakeUp,
        async runTool(...args: Parameters<typeof runTool>) {
          toolStarted = true;
          await toolGate;
          return runTool(...args);
        },
        async generate(messages: Message[]): Promise<AssistantMessage> {
          histories.push(messages);
          if (messages.at(-1)?.role === "system")
            return {
              role: "assistant",
              content: "Let me check the time.",
              tool_calls: [
                {
                  id: "time",
                  type: "function",
                  function: {
                    name: "get_time",
                    arguments: '{"timezone":"UTC"}',
                  },
                },
              ],
            };
          return { role: "assistant", content: "Here is the current time." };
        },
      },
    });
    t.after(async () => {
      releaseTool();
      await db.deleteFrom("chat").where("id", "=", chatId).execute();
      await db.destroy();
      await env.teardown();
    });
    await db.insertInto("chat").values({ id: chatId }).execute();
    await worker.runUntil(async () => {
      // Schedule a wake-up 60 days out
      const handle = await env.client.workflow.start("conversation", {
        workflowId: taskQueue,
        taskQueue,
        args: [chatId],
      });
      const now = await env.currentTimeMs();
      await handle.executeUpdate(MANAGE_WAKE_UP, {
        args: [
          {
            action: "create",
            id: "later",
            instruction: "Check the time.",
            at: new Date(now + 60 * 86400_000).toISOString(),
          },
        ],
      });
      // The chat stays open past 30 days without any turn
      await env.sleep("31 days");
      assert.equal((await handle.describe()).status.name, "RUNNING");
      assert.equal(
        (
          await db
            .selectFrom("turn")
            .select("id")
            .where("chatId", "=", chatId)
            .execute()
        ).length,
        0,
      );
      // The wake-up starts a turn that texts before and after its tool
      await env.sleep("29 days");
      await waitFor(async () => toolStarted);
      const turn = await db
        .selectFrom("turn")
        .select("id")
        .where("chatId", "=", chatId)
        .executeTakeFirstOrThrow();
      releaseTool();
      await waitForTurn(db, turn.id);
      const replies = await db
        .selectFrom("message")
        .innerJoin("part", "part.messageId", "message.id")
        .select("part.text")
        .where("message.turnId", "=", turn.id)
        .where("message.role", "=", "assistant")
        .where("part.type", "=", "text")
        .orderBy("message.position")
        .orderBy("part.position")
        .execute();
      assert.deepEqual(
        replies.map((reply) => reply.text),
        ["Let me check the time.", "Here is the current time."],
      );
      assert.equal(
        histories[0]!.filter((message) => message.role === "user").length,
        0,
      );
      // A reply 29 days later restarts the 30-day clock
      await env.sleep("29 days");
      assert.equal((await handle.describe()).status.name, "RUNNING");
      const followup = randomUUID();
      await handle.executeUpdate(SUBMIT_TURN, {
        args: [{ id: followup, text: "Thanks!" }],
      });
      await waitForTurn(db, followup);
      // The chat closes 30 days after that reply
      await env.sleep("29 days");
      assert.equal((await handle.describe()).status.name, "RUNNING");
      await env.sleep("2 days");
      await handle.result();
      assert.ok(
        (
          await db
            .selectFrom("chat")
            .select("inactiveAt")
            .where("id", "=", chatId)
            .executeTakeFirstOrThrow()
        ).inactiveAt,
      );
    });
  },
);

test(
  "recurring and paused wake-ups survive rollover; deleting the last overdue schedule closes the chat",
  { timeout: 60_000 },
  async (t) => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const chatId = randomUUID();
    const taskQueue = `rollover:${chatId}`;
    let turns = 0;
    let closed = false;
    const destinations: string[] = [];
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: require.resolve("./workflows"),
      activities: {
        async beginTurn() {
          turns++;
          return true;
        },
        async loadHistory() {
          return [];
        },
        async generate() {
          return { role: "assistant", content: "Hello" };
        },
        async updateTurn() {},
        async failTurn() {},
        async sendText(destination: string) {
          destinations.push(destination);
        },
        async closeChat() {
          closed = true;
        },
        planWakeUp,
      },
    });
    t.after(async () => {
      await env.teardown();
    });
    await worker.runUntil(async () => {
      // Start with 100 queued texts and a monthly wake-up
      const now = await env.currentTimeMs();
      const handle = await env.client.workflow.start("conversation", {
        workflowId: taskQueue,
        taskQueue,
        args: [
          chatId,
          {
            lastActivityAt: now,
            linqChatId: "sms-rollover",
            pending: Array.from({ length: 100 }, () => ({
              id: randomUUID(),
              text: "Hello",
            })),
            wakeUps: [
              {
                id: "monthly",
                instruction: "Check in",
                nextRunAt: now + 60 * 86400_000,
                cron: "0 9 1 * *",
                timezone: "UTC",
                paused: false,
              },
            ],
          } satisfies ConversationState,
        ],
      });
      // The workflow continues as a new run and keeps its wake-up and thread
      const originalRun = (await handle.describe()).runId;
      await waitFor(
        async () => (await handle.describe()).runId !== originalRun,
      );
      const state = await handle.query<ConversationState>(CONVERSATION_QUERY);
      assert.equal(turns, 100);
      assert.equal(state.wakeUps[0]?.id, "monthly");
      assert.equal(state.linqChatId, "sms-rollover");
      // The wake-up texts the saved thread and plans its next run
      await env.sleep("61 days");
      await waitFor(async () => turns > 100);
      await waitFor(async () => destinations.length === 1);
      assert.deepEqual(destinations, ["sms-rollover"]);
      const afterWake =
        await handle.query<ConversationState>(CONVERSATION_QUERY);
      assert.equal(afterWake.wakeUps.length, 1);
      assert.ok(afterWake.wakeUps[0]!.nextRunAt > now + 60 * 86400_000);
      // A paused wake-up still keeps the chat open
      await handle.executeUpdate(MANAGE_WAKE_UP, {
        args: [{ action: "pause", id: "monthly" }],
      });
      await env.sleep("31 days");
      assert.equal(closed, false);
      // Deleting it closes the overdue chat
      await handle.executeUpdate(MANAGE_WAKE_UP, {
        args: [{ action: "delete", id: "monthly" }],
      });
      await handle.result();
      assert.equal(closed, true);
    });
  },
);

test(
  "an agent-created wake-up is saved as a tool result and resumes the same conversation",
  { timeout: 60_000 },
  async (t) => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const db = createDatabaseClient();
    const chatId = randomUUID();
    const inputId = randomUUID();
    const taskQueue = `agent-schedule:${chatId}`;
    const destinations: string[] = [];
    const events: string[] = [];
    const at = new Date(
      (await env.currentTimeMs()) + 40 * 86400_000,
    ).toISOString();
    let scheduled = false;
    let rejectedPastTime = false;
    let woke = false;
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: require.resolve("./workflows"),
      activities: {
        beginTurn: createBeginTurn(db),
        closeChat: createCloseChat(db),
        failTurn: createFailTurn(db),
        loadHistory: createLoadHistory(db),
        updateTurn: createUpdateTurn(db),
        async planWakeUp(...args: Parameters<typeof planWakeUp>) {
          events.push("plan");
          return planWakeUp(...args);
        },
        async sendText(destination: string, text: string) {
          destinations.push(destination);
          events.push(text);
        },
        async generate(messages: Message[]): Promise<AssistantMessage> {
          if (!rejectedPastTime) {
            rejectedPastTime = true;
            return {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "past",
                  type: "function",
                  function: {
                    name: "schedule_wake_up",
                    arguments: JSON.stringify({
                      action: "create",
                      at: "2020-01-01T00:00:00Z",
                      instruction: "Follow up about Tokyo.",
                    }),
                  },
                },
              ],
            };
          }
          if (!scheduled) {
            assert.match(messages.at(-1)!.content!, /must be in the future/);
            scheduled = true;
            return {
              role: "assistant",
              content: "I will arrange that.",
              tool_calls: [
                {
                  id: "schedule-1",
                  type: "function",
                  function: {
                    name: "schedule_wake_up",
                    arguments: JSON.stringify({
                      action: "create",
                      at,
                      instruction: "Follow up about Tokyo.",
                    }),
                  },
                },
              ],
            };
          }
          woke ||= messages.some(
            (message) =>
              message.role === "system" &&
              message.content.endsWith("Follow up about Tokyo."),
          );
          return {
            role: "assistant",
            content: woke ? "Following up about Tokyo." : "Scheduled.",
          };
        },
      },
    });
    t.after(async () => {
      await db.deleteFrom("chat").where("id", "=", chatId).execute();
      await db.destroy();
      await env.teardown();
    });
    await worker.runUntil(async () => {
      // Ask for a reminder; the model first picks a past time, then fixes it
      const handle = await env.client.workflow.start("conversation", {
        workflowId: taskQueue,
        taskQueue,
        args: [chatId],
      });
      await handle.executeUpdate(SUBMIT_TURN, {
        args: [
          {
            id: inputId,
            text: "Remind me about Tokyo in 40 days.",
            linqChatId: "sms-tokyo",
          },
        ],
        updateId: inputId,
      });
      // The wake-up gets a stable ID, and its tool result is saved
      await waitForTurn(db, inputId);
      const state = await handle.query<ConversationState>(CONVERSATION_QUERY);
      assert.equal(state.wakeUps[0]?.id, `${inputId}:schedule-1`);
      assert.equal(state.linqChatId, "sms-tokyo");
      const tool = await db
        .selectFrom("part")
        .innerJoin("message", "message.id", "part.messageId")
        .select(["part.errorText", "part.output"])
        .where("message.turnId", "=", inputId)
        .where("part.type", "=", "tool")
        .where("part.toolCallId", "=", "schedule-1")
        .executeTakeFirstOrThrow();
      assert.equal(tool.errorText, null);
      assert.equal(JSON.parse(String(tool.output)).schedules.length, 1);
      // The wake-up resumes the same chat and texts the same thread
      await env.sleep("41 days");
      await waitFor(async () => woke);
      await handle.result();
      const turns = await db
        .selectFrom("turn")
        .select("chatId")
        .where("chatId", "=", chatId)
        .execute();
      assert.equal(turns.length, 2);
      assert.deepEqual(events, [
        "plan",
        "I will arrange that.",
        "plan",
        "Scheduled.",
        "Following up about Tokyo.",
      ]);
      assert.ok(destinations.every((chat) => chat === "sms-tokyo"));
    });
  },
);

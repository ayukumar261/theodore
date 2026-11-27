// Temporal
import {
  allHandlersFinished,
  ApplicationFailure,
  condition,
  continueAsNew,
  defineQuery,
  defineUpdate,
  log,
  proxyActivities,
  setHandler,
  uuid4,
  workflowInfo,
} from "@temporalio/workflow";

// Agent
import {
  CONVERSATION_QUERY,
  type ConversationState,
  INACTIVITY_MS,
  MANAGE_WAKE_UP,
  MAX_TOOL_CALLS,
  type Message,
  type ScheduledWakeUp,
  SUBMIT_TURN,
  type ToolResult,
  type TurnInput,
} from "./types";

// Activities
import type { createBeginTurn } from "../activities/begin-turn/begin-turn";
import type { createCloseChat } from "../activities/close-chat/close-chat";
import type { createFailTurn } from "../activities/fail-turn/fail-turn";
import type { createGenerate } from "../activities/generate/generate";
import type { createLoadHistory } from "../activities/load-history/load-history";
import type { planWakeUp as planWakeUpActivity } from "../activities/plan-wake-up/plan-wake-up";
import type { createRouteMessage } from "../activities/route-message/route-message";
import type { createRunTool } from "../activities/run-tool/run-tool";
import type { createSendText } from "../activities/send-text/send-text";
import type { createSendTurn } from "../activities/send-turn/send-turn";
import type { createUpdateTurn } from "../activities/update-turn/update-turn";

// Tools
import { scheduleWakeUp } from "../tools/schedule-wake-up/schedule-wake-up";

// Database writes and wake-up planning finish quickly; retry them until they do
const { beginTurn, loadHistory, updateTurn, failTurn, closeChat, planWakeUp } =
  proxyActivities<{
    beginTurn: ReturnType<typeof createBeginTurn>;
    loadHistory: ReturnType<typeof createLoadHistory>;
    updateTurn: ReturnType<typeof createUpdateTurn>;
    failTurn: ReturnType<typeof createFailTurn>;
    closeChat: ReturnType<typeof createCloseChat>;
    planWakeUp: typeof planWakeUpActivity;
  }>({ startToCloseTimeout: "15 seconds" });
// Model calls and routing can be slow; give up after three attempts
const { generate, routeMessage, sendTurn } = proxyActivities<{
  generate: ReturnType<typeof createGenerate>;
  routeMessage: ReturnType<typeof createRouteMessage>;
  sendTurn: ReturnType<typeof createSendTurn>;
}>({ startToCloseTimeout: "2 minutes", retry: { maximumAttempts: 3 } });
// Tools should answer quickly; give up after three attempts
const { runTool } = proxyActivities<{
  runTool: ReturnType<typeof createRunTool>;
}>({
  startToCloseTimeout: "10 seconds",
  retry: { maximumAttempts: 3 },
});
// Keep retrying a text for up to five minutes
const { sendText } = proxyActivities<{
  sendText: ReturnType<typeof createSendText>;
}>({
  startToCloseTimeout: "20 seconds",
  scheduleToCloseTimeout: "5 minutes",
  retry: { initialInterval: "1 second", maximumInterval: "30 seconds" },
});

// Messages the conversation workflow accepts from outside
const submitTurn = defineUpdate<boolean, [TurnInput]>(SUBMIT_TURN);
const changeWakeUp = defineUpdate<ScheduledWakeUp[], [unknown]>(MANAGE_WAKE_UP);
const conversationState = defineQuery<ConversationState>(CONVERSATION_QUERY);

/**
 * receive routes one incoming input to a conversation and delivers it.
 *
 * The steps are:
 * 1. Ask routeMessage to pick an open chat with Jev, or to create a new one.
 * 2. Ask sendTurn to queue the input in that chat's conversation workflow.
 * 3. If that chat closed in the meantime, route again without it.
 *
 * Temporal records the routing result before delivery, so a retried delivery
 * cannot send the input to a different chat. startReceive starts this
 * workflow with the ID input:<input ID>.
 *
 * @param input - The text or wake-up to route.
 * @returns The ID of the chat that received the input.
 * @throws ApplicationFailure when three chosen chats close before delivery.
 */
export async function receive(input: TurnInput): Promise<string> {
  const closed: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    // Pick a chat, skipping any that closed during an earlier attempt
    const { chatId, delivered } = await routeMessage(input, closed);
    if (delivered || (await sendTurn(chatId, input))) return chatId;
    closed.push(chatId);
  }
  throw ApplicationFailure.nonRetryable(
    "The selected conversations closed before delivery; retry the message",
  );
}

/**
 * conversation owns one chat: its queue of turns, its wake-ups, and its
 * inactivity deadline. Its workflow ID is chat:<chat ID>.
 *
 * The steps are:
 * 1. Queue a wake-up that is due, and plan the next run of a recurring one.
 * 2. Run the next queued input as a turn.
 * 3. Continue as a new run after 100 inputs, or when Temporal suggests it.
 * 4. Close the chat after 30 days without activity, unless it has wake-ups.
 * 5. Otherwise, sleep until an input arrives, the wake-ups change, or the
 *    next deadline passes.
 *
 * Inputs arrive through the submitTurn update. Wake-ups change through the
 * manageWakeUp update or the schedule_wake_up tool. The conversationState
 * query shows the queue and wake-ups.
 *
 * @param chatId - The chat this workflow owns.
 * @param state - The queue, wake-ups, and activity time from the previous run.
 */
export async function conversation(
  chatId: string,
  state: ConversationState = {
    pending: [],
    wakeUps: [],
    lastActivityAt: Date.now(),
  },
): Promise<void> {
  // Refuse new work once the chat starts closing
  let closing = false;
  // Count handler changes so the sleep below wakes up for them
  let revision = 0;
  // Count the inputs handled in this run
  let processed = 0;

  /**
   * manageWakeUp applies one wake-up command to this chat's list.
   *
   * planWakeUp checks the command and calculates its next run time; this
   * function stores the result. Both the manageWakeUp update and the
   * schedule_wake_up tool use it.
   *
   * @param command - The unchecked command, such as the model's tool arguments.
   * @returns The chat's wake-ups after the change.
   * @throws ApplicationFailure when the chat is closing, the command is
   *   invalid, or the wake-up ID is unknown.
   */
  async function manageWakeUp(command: unknown): Promise<ScheduledWakeUp[]> {
    // Refuse changes once the chat starts closing
    if (closing)
      throw ApplicationFailure.nonRetryable("This conversation is inactive");

    // Check the command, then apply it to the list
    const planned = await planWakeUp(command, Date.now());
    if (planned.action === "create") {
      // Replace any wake-up with the same ID
      state.wakeUps = state.wakeUps.filter(
        (wake) => wake.id !== planned.schedule.id,
      );
      state.wakeUps.push(planned.schedule);
    } else if (planned.action !== "list") {
      // Change an existing wake-up
      const wake = state.wakeUps.find((item) => item.id === planned.id);
      if (!wake) throw ApplicationFailure.nonRetryable("Unknown wake-up ID");
      if (planned.action === "delete")
        state.wakeUps = state.wakeUps.filter((item) => item !== wake);
      if (planned.action === "pause") wake.paused = true;
      if (planned.action === "resume") wake.paused = false;
      if (planned.action === "trigger")
        state.pending.push({ id: uuid4(), instruction: wake.instruction });
    }
    revision++;
    return state.wakeUps;
  }

  // Queue each input once, even when its update is delivered twice
  setHandler(submitTurn, (input) => {
    if (closing) return false;
    if (!state.pending.some((pending) => pending.id === input.id))
      state.pending.push(input);
    revision++;
    return true;
  });
  setHandler(changeWakeUp, manageWakeUp);
  setHandler(conversationState, () => state);

  while (true) {
    // Queue a wake-up that is due
    const due = state.wakeUps.find(
      (wake) => !wake.paused && wake.nextRunAt <= Date.now(),
    );
    if (due) {
      state.pending.push({ id: uuid4(), instruction: due.instruction });
      // Plan the next run of a recurring wake-up; remove a one-time wake-up
      if (due.cron) {
        const next = await planWakeUp(
          {
            action: "create",
            id: due.id,
            instruction: due.instruction,
            cron: due.cron,
            timezone: due.timezone,
          },
          Date.now(),
        );
        if (next.action === "create") due.nextRunAt = next.schedule.nextRunAt;
      } else {
        state.wakeUps = state.wakeUps.filter((wake) => wake !== due);
      }
    }

    // Run the next queued input as a turn
    const input = state.pending.shift();
    if (input) {
      // Remember the Linq thread so later wake-ups can text it
      if ("linqChatId" in input && input.linqChatId)
        state.linqChatId = input.linqChatId;
      // Answer a text in its own thread, and a wake-up in the last known one
      const destination =
        "instruction" in input ? state.linqChatId : input.linqChatId;
      if (await runTurn(chatId, input, manageWakeUp, destination))
        state.lastActivityAt = Date.now();
      processed++;
    }

    // Finish wake-up updates before closing or carrying state into a new run
    await condition(allHandlersFinished);
    // Start a new run with the same state to keep the event history small
    if (processed >= 100 || workflowInfo().continueAsNewSuggested) {
      await continueAsNew<typeof conversation>(chatId, state);
    }
    if (state.pending.length > 0) continue;

    // Close the chat after 30 days without activity, unless it has wake-ups
    const idleDeadline = state.lastActivityAt + INACTIVITY_MS;
    if (state.wakeUps.length === 0 && Date.now() >= idleDeadline) {
      closing = true;
      await closeChat(chatId);
      return;
    }

    // Sleep until the next unpaused wake-up, or until the inactivity deadline
    // when there are no wake-ups. Paused wake-ups still keep the chat open
    const nextWake = Math.min(
      ...state.wakeUps
        .filter((wake) => !wake.paused)
        .map((wake) => wake.nextRunAt),
    );
    const deadline = state.wakeUps.length ? nextWake : idleDeadline;
    // Wake early when an input arrives or a handler changes the wake-ups
    const observed = revision;
    const changed = () => state.pending.length > 0 || revision !== observed;
    if (Number.isFinite(deadline))
      await condition(changed, Math.max(1, deadline - Date.now()));
    else await condition(changed);
  }
}

/**
 * runTurn answers one input, using at most MAX_TOOL_CALLS (50) tool calls.
 *
 * The steps are:
 * 1. Save the turn and its input with beginTurn, unless it already finished.
 * 2. Load the chat's history and add the wake-up instruction, if any.
 * 3. Ask the model for a reply, and text any reply text right away.
 * 4. Run the reply's tool calls, then save the reply with their results.
 * 5. Repeat until a reply has no tool calls; saving it completes the turn.
 *
 * Every reply but the last runs at least one tool, so the tool budget also
 * limits the model calls. A reply that would go over the budget fails the
 * turn before its text is sent or its tools run.
 *
 * An error marks the turn failed instead of failing the workflow. This
 * function is not exported because Temporal registers every export of this
 * file as a workflow.
 *
 * @param chatId - The chat that owns the turn.
 * @param input - The user's text or the wake-up instruction.
 * @param manageWakeUp - Changes the chat's wake-ups for schedule_wake_up.
 * @param linqChatId - The Linq thread that receives the replies, if any.
 * @returns False when the input already finished, otherwise true.
 */
async function runTurn(
  chatId: string,
  input: TurnInput,
  manageWakeUp: (command: unknown) => Promise<ScheduledWakeUp[]>,
  linqChatId?: string,
): Promise<boolean> {
  // Skip an input whose turn already finished
  if (!(await beginTurn(chatId, input))) return false;
  try {
    // Give the model its instructions, then the chat so far
    const messages: Message[] = [
      {
        role: "system",
        content: [
          "You are Theodore, a helpful personal assistant for one user. Keep replies concise.",
          "You talk to the user over iMessage, which shows plain text only. Never use Markdown or any other formatting: no asterisks or underscores for bold or italics, no # headings, no tables, no backticks or code blocks, and no [text](url) links. Write the way a person texts. For a list, put each item on its own line, numbered (1.) or starting with a plain hyphen. Paste links as bare URLs.",
          "Use get_time for the current date or time.",
          "Search the web for news, weather, prices, hours, or anything else that may have changed or that you are unsure of.",
          "Use update_chat early in each new conversation, including agent-initiated conversations, to give it a concise title and a brief description of its topic and purpose. Revise these when the topic develops; they help route future messages to this conversation.",
          "Wake-ups belong to this conversation; use schedule_wake_up to arrange follow-ups, and only claim something is scheduled after the tool succeeds.",
          "The user's default timezone is America/Los_Angeles.",
        ].join(" "),
      },
      ...(await loadHistory(chatId)),
    ];
    // Tell the model why it woke up
    if ("instruction" in input) {
      messages.push({
        role: "system",
        content: `Scheduled or manual agent wake-up: ${input.instruction}`,
      });
    }
    let toolCalls = 0;
    for (let step = 1; ; step++) {
      const response = await generate(messages);
      const calls = response.tool_calls ?? [];

      // Stop a turn before it runs more than MAX_TOOL_CALLS tools
      toolCalls += calls.length;
      if (toolCalls > MAX_TOOL_CALLS)
        throw new Error(`Agent exceeded ${MAX_TOOL_CALLS} tool calls`);

      // Text the reply right away, even before its tools run ("Let me check.")
      if (linqChatId && response.content?.trim())
        await sendText(linqChatId, response.content);

      // Run each tool call. schedule_wake_up changes this workflow's wake-ups,
      // so it runs here; every other tool runs in the runTool activity
      const results: ToolResult[] = [];
      const toolMessages: Message[] = [];
      for (const call of calls) {
        const result =
          call.function.name === "schedule_wake_up"
            ? await scheduleWakeUp(call, manageWakeUp, `${input.id}:${call.id}`)
            : await runTool(call, chatId);
        results.push(result);
        toolMessages.push({
          role: "tool",
          tool_call_id: call.id,
          content: result.content,
        });
      }

      // Save the reply with its tool results; a reply without tools completes
      // the turn
      await updateTurn(input.id, step, response, results);
      messages.push(response, ...toolMessages);
      if (!calls.length) {
        log.info("Turn completed", { chatId, turnId: input.id });
        break;
      }
    }
  } catch (error) {
    // Record the failure instead of failing the workflow
    await failTurn(input.id);
    log.error("Turn failed", { chatId, turnId: input.id, error });
  }
  return true;
}

// Node
import assert from "node:assert/strict";
import { test } from "node:test";

// Agent
import type {
  ScheduledWakeUp,
  ToolCall,
  WakeUpCommand,
} from "../../agent/types";

// Tools
import { scheduleWakeUp } from "./schedule-wake-up";

/**
 * call builds the model's schedule_wake_up call for a command.
 *
 * @param command - The tool arguments.
 * @returns A tool call with the command as JSON arguments.
 */
function call(command: WakeUpCommand): ToolCall {
  return {
    id: "schedule-1",
    type: "function",
    function: {
      name: "schedule_wake_up",
      arguments: JSON.stringify(command),
    },
  };
}

test("forwards a create command and its stable default ID, then returns the schedules", async (t) => {
  const command: WakeUpCommand = {
    action: "create",
    instruction: "Follow up about Tokyo.",
    at: "2027-01-15T09:00:00-08:00",
  };
  const defaultId = "turn-1:schedule-1";
  const schedules: ScheduledWakeUp[] = [
    {
      id: defaultId,
      instruction: command.instruction,
      nextRunAt: Date.parse(command.at!),
      timezone: "UTC",
      paused: false,
    },
  ];
  const manageWakeUp = t.mock.fn(async () => schedules);

  // Create a wake-up without naming an ID
  const result = await scheduleWakeUp(call(command), manageWakeUp, defaultId);

  // The command gets the default ID, and the model sees the schedules
  assert.equal(manageWakeUp.mock.callCount(), 1);
  assert.deepEqual(manageWakeUp.mock.calls[0]!.arguments, [
    { id: defaultId, ...command },
  ]);
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content), { schedules });
});

test("treats blank and null fields as omitted, so the default ID still applies", async (t) => {
  const defaultId = "turn-1:schedule-1";
  const manageWakeUp = t.mock.fn(async (): Promise<ScheduledWakeUp[]> => []);

  // A dated reminder that also sends the fields it does not use
  const result = await scheduleWakeUp(
    {
      id: "schedule-1",
      type: "function",
      function: {
        name: "schedule_wake_up",
        arguments: JSON.stringify({
          action: "create",
          id: "",
          instruction: "Remind the user to download songs from Freegal.",
          at: "2026-11-30T09:00:00-08:00",
          cron: "",
          timezone: " ",
          paused: null,
        }),
      },
    },
    manageWakeUp,
    defaultId,
  );

  // Only the filled-in fields reach the workflow, under the default ID
  assert.equal(result.isError, false);
  assert.deepEqual(manageWakeUp.mock.calls[0]!.arguments, [
    {
      id: defaultId,
      action: "create",
      instruction: "Remind the user to download songs from Freegal.",
      at: "2026-11-30T09:00:00-08:00",
    },
  ]);
});

test("preserves explicit schedule IDs and forwards all management actions", async (t) => {
  const commands: WakeUpCommand[] = [
    {
      action: "create",
      id: "morning",
      instruction: "Check in.",
      cron: "0 9 * * *",
      timezone: "America/Los_Angeles",
    },
    { action: "list" },
    { action: "delete", id: "morning" },
    { action: "pause", id: "morning" },
    { action: "resume", id: "morning" },
    { action: "trigger", id: "morning" },
  ];
  for (const command of commands) {
    // Send each action once
    const manageWakeUp = t.mock.fn(async () => []);
    const result = await scheduleWakeUp(
      call(command),
      manageWakeUp,
      "fallback",
    );

    // An explicit ID replaces the default
    assert.equal(manageWakeUp.mock.callCount(), 1);
    assert.deepEqual(manageWakeUp.mock.calls[0]!.arguments, [
      { id: "fallback", ...command },
    ]);
    assert.deepEqual(result, { content: '{"schedules":[]}', isError: false });
  }
});

test("malformed JSON and unknown tools fail without changing schedules", async (t) => {
  for (const fn of [
    { name: "schedule_wake_up", arguments: "{" },
    { name: "unknown", arguments: '{"action":"list"}' },
  ]) {
    // Send a call that cannot be read
    const manageWakeUp = t.mock.fn(async () => []);
    const result = await scheduleWakeUp(
      { ...call({ action: "list" }), function: fn },
      manageWakeUp,
      "fallback",
    );

    // The model reads an error, and the wake-ups are untouched
    assert.equal(result.isError, true);
    assert.match(result.content, /^Scheduling failed:/);
    assert.equal(manageWakeUp.mock.callCount(), 0);
  }
});

test("scheduling failures expose a useful error, including wrapped activity failures", async () => {
  for (const [error, message] of [
    [new Error("Unknown wake-up ID"), "Unknown wake-up ID"],
    [
      new Error("Activity task failed", {
        cause: new Error("The wake-up must be in the future"),
      }),
      "The wake-up must be in the future",
    ],
    [null, "Invalid arguments"],
  ] as const) {
    // Fail the change with this error
    const result = await scheduleWakeUp(
      call({ action: "list" }),
      async () => {
        throw error;
      },
      "fallback",
    );

    // The model reads the underlying reason
    assert.deepEqual(result, {
      content: `Scheduling failed: ${message}`,
      isError: true,
    });
  }
});

// Agent
import type { ScheduledWakeUp, ToolCall, ToolResult } from "../../agent/types";

/** scheduleWakeUpDefinition describes the schedule_wake_up tool to the model. */
export const scheduleWakeUpDefinition = {
  type: "function" as const,
  function: {
    name: "schedule_wake_up",
    description:
      "Manage wake-ups belonging to this conversation. Create a one-time wake-up using at (ISO date/time with UTC offset), or a recurring wake-up using cron and an IANA timezone. Use an existing ID to replace a schedule. You can also list, delete, pause, resume, or trigger a schedule. Use get_time when you need the current date to calculate a future time.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "list", "delete", "pause", "resume", "trigger"],
        },
        id: {
          type: "string",
          description:
            "Required for delete, pause, resume, and trigger. Optional for create.",
        },
        instruction: {
          type: "string",
          description: "What to do when waking up; required for create.",
        },
        at: {
          type: "string",
          description: "One-time ISO timestamp including Z or a UTC offset.",
        },
        cron: {
          type: "string",
          description:
            "Recurring cron expression, for example 0 9 * * *. Use either at or cron.",
        },
        timezone: {
          type: "string",
          description: "IANA timezone for cron. Defaults to UTC.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
};

/**
 * scheduleWakeUp runs the schedule_wake_up tool inside the conversation workflow.
 *
 * Wake-ups live in the workflow, and activities cannot change workflow state.
 * So instead of running in the runTool activity, this tool calls the
 * manageWakeUp function that the workflow passes in.
 *
 * @param call - The model's tool call.
 * @param manageWakeUp - The conversation's function for changing its wake-ups.
 * @param defaultId - The ID to use when the model does not name one.
 * @returns The chat's wake-ups after the change, or an error the model can read.
 */
export async function scheduleWakeUp(
  call: ToolCall,
  manageWakeUp: (command: unknown) => Promise<ScheduledWakeUp[]>,
  defaultId: string,
): Promise<ToolResult> {
  try {
    // Refuse a call meant for another tool
    if (call.function.name !== "schedule_wake_up")
      throw new Error("Unknown tool");

    // Some models send every field, so blank or null ones count as omitted
    const args = JSON.parse(call.function.arguments) as object | null;
    const given = Object.entries(args ?? {}).filter(
      ([, value]) =>
        value !== null && !(typeof value === "string" && !value.trim()),
    );

    // Use the default ID unless the model names one
    const schedules = await manageWakeUp({
      id: defaultId,
      ...Object.fromEntries(given),
    });
    return { content: JSON.stringify({ schedules }), isError: false };
  } catch (error) {
    // Show the model the reason behind an activity failure, not the wrapper
    const cause =
      error instanceof Error && error.cause instanceof Error
        ? error.cause
        : error;
    return {
      content: `Scheduling failed: ${cause instanceof Error ? cause.message : "Invalid arguments"}`,
      isError: true,
    };
  }
}

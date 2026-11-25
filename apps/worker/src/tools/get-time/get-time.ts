// Agent
import type { ToolCall, ToolResult } from "../../agent/types";

/** getTimeDefinition describes the get_time tool to the model. */
export const getTimeDefinition = {
  type: "function" as const,
  function: {
    name: "get_time",
    description: "Get the current date and time in an IANA timezone.",
    parameters: {
      type: "object",
      properties: {
        timezone: {
          type: "string",
          description: "IANA timezone, such as America/Los_Angeles or UTC.",
        },
      },
      required: ["timezone"],
      additionalProperties: false,
    },
  },
};

/**
 * getTime runs the get_time tool, which reads the clock in a given timezone.
 *
 * It runs inside the runTool activity, so Temporal records the reading.
 *
 * @param call - The model's tool call.
 * @returns The time in UTC and local form, or an error the model can read.
 */
export async function getTime(call: ToolCall): Promise<ToolResult> {
  try {
    // Require a timezone argument
    if (call.function.name !== "get_time") throw new Error("Unknown tool");
    const args: unknown = JSON.parse(call.function.arguments);
    if (
      !args ||
      typeof args !== "object" ||
      !("timezone" in args) ||
      typeof args.timezone !== "string" ||
      !args.timezone.trim()
    ) {
      throw new Error("timezone must be an IANA timezone string");
    }

    // Read the clock once and show it in both forms
    const now = new Date();
    return {
      content: JSON.stringify({
        timezone: args.timezone,
        utc: now.toISOString(),
        local: new Intl.DateTimeFormat("en-US", {
          timeZone: args.timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now),
      }),
      isError: false,
    };
  } catch (error) {
    // Tell the model what went wrong instead of failing the turn
    return {
      content: `get_time failed: ${error instanceof Error ? error.message : "Invalid arguments"}`,
      isError: true,
    };
  }
}

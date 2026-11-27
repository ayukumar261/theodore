// Temporal
import { ApplicationFailure } from "@temporalio/common";

// Cron Parser
import { CronExpressionParser } from "cron-parser";

// Zod
import { z } from "zod";

// Agent
import type { PlannedWakeUp } from "../../agent/types";

// Constants
const commandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    id: z.string().trim().min(1),
    instruction: z.string().trim().min(1),
    at: z.iso.datetime({ offset: true }).optional(),
    cron: z.string().trim().min(1).optional(),
    timezone: z.string().default("UTC"),
  }),
  z.object({
    action: z.enum(["delete", "pause", "resume", "trigger"]),
    id: z.string().trim().min(1),
  }),
  z.object({ action: z.literal("list") }),
]);

/**
 * planWakeUp checks a wake-up command and calculates when it should run.
 *
 * This is an activity rather than workflow code because Temporal replays
 * workflow code and expects the same result each time. Calendar math can
 * change with a timezone database update; an activity's result is recorded
 * once. The workflow keeps the wake-ups and their timers.
 *
 * @param command - The unchecked command, such as the model's tool arguments.
 * @param now - The current time in milliseconds, from the workflow's clock.
 * @returns The command, with the next run time for a create command.
 * @throws ApplicationFailure (not retried) when the command is invalid or the
 *   time is not in the future.
 */
export async function planWakeUp(
  command: unknown,
  now: number,
): Promise<PlannedWakeUp> {
  try {
    // Check the command's shape; only create needs more work
    const parsed = commandSchema.parse(command);
    if (parsed.action !== "create") return parsed;

    // Require one date or one cron expression, and a known timezone
    if (parsed.at && parsed.cron) {
      throw new Error(
        "Use at for a one-time wake-up or cron for a recurring one, not both. To repeat for a limited time, create one wake-up per date with at.",
      );
    }
    if (!parsed.at && !parsed.cron) {
      throw new Error(
        "Provide at for a one-time wake-up or cron for a recurring one.",
      );
    }
    new Intl.DateTimeFormat("en-US", { timeZone: parsed.timezone });

    // Find the next cron match, or use the one-time date
    const nextRunAt = parsed.cron
      ? CronExpressionParser.parse(parsed.cron, {
          currentDate: now,
          hashSeed: parsed.id,
          tz: parsed.timezone,
        })
          .next()
          .getTime()
      : Date.parse(parsed.at!);
    if (!Number.isFinite(nextRunAt) || nextRunAt <= now) {
      throw new Error("The wake-up must be in the future");
    }
    return {
      action: "create",
      schedule: {
        id: parsed.id,
        instruction: parsed.instruction,
        nextRunAt,
        cron: parsed.cron,
        timezone: parsed.timezone,
        paused: false,
      },
    };
  } catch (error) {
    // Report every problem as a final failure the model can read
    throw ApplicationFailure.nonRetryable(
      error instanceof Error ? error.message : "Invalid wake-up",
    );
  }
}

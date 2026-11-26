// Temporal
import { activityInfo } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";

// Linq
import Linq from "@linqapp/sdk";

/**
 * createSendText builds the sendText activity, which texts a reply through Linq.
 *
 * The idempotency key is the workflow run ID plus this activity's ID. Both
 * stay the same when Temporal retries the activity, and differ for every other
 * text, so a retry cannot send the same text twice.
 *
 * @param client - The Linq client.
 * @returns sendText(linqChatId, text), where linqChatId is the Linq thread,
 *   not Theodore's chat.
 * @throws ApplicationFailure when Linq rejects the text. Client errors other
 *   than 408, 409, and 429 are not retried.
 */
export function createSendText(client: Linq) {
  return async function sendText(
    linqChatId: string,
    text: string,
  ): Promise<void> {
    // Only the conversation workflow schedules this, so the run ID is set
    const { workflowExecution, activityId } = activityInfo();
    try {
      await client.chats.messages.send(linqChatId, {
        message: {
          parts: [{ type: "text", value: text }],
          idempotency_key: `theodore:${workflowExecution!.runId}:${activityId}`,
        },
      });
    } catch (error) {
      // Retry timeouts, conflicts, rate limits, and server errors only
      if (error instanceof Linq.APIError) {
        const status = error.status;
        throw ApplicationFailure.create({
          message: `Linq send failed (HTTP ${status ?? "unknown"})`,
          nonRetryable:
            status !== undefined &&
            status >= 400 &&
            status < 500 &&
            ![408, 409, 429].includes(status),
        });
      }
      throw error;
    }
  };
}

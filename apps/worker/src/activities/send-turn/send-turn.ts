// Temporal
import {
  type Client,
  WithStartWorkflowOperation,
  WorkflowExecutionAlreadyStartedError,
} from "@temporalio/client";

// Database
import type { Database } from "@repo/db";

// Agent
import { SUBMIT_TURN, TASK_QUEUE, type TurnInput } from "../../agent/types";

/**
 * createSendTurn builds the sendTurn activity, which queues an input in its
 * chat's conversation workflow.
 *
 * It sends the submitTurn update to chat:<chat ID>, starting the workflow if
 * it is not running. The update ID is the input ID, so a retried delivery
 * queues the input once.
 *
 * @param db - The database, to check that the chat is still open.
 * @param client - The Temporal client.
 * @param taskQueue - The worker's task queue; tests pass their own.
 * @returns sendTurn(chatId, input), which resolves to false when the chat has
 *   closed, so receive can route the input again.
 */
export function createSendTurn(
  db: Database,
  client: Client,
  taskQueue = TASK_QUEUE,
) {
  return async function sendTurn(
    chatId: string,
    input: TurnInput,
  ): Promise<boolean> {
    // Skip a chat that has closed
    const chat = await db
      .selectFrom("chat")
      .select("inactiveAt")
      .where("id", "=", chatId)
      .executeTakeFirst();
    if (!chat || chat.inactiveAt) return false;

    // Queue the input, starting the workflow if needed. A closed chat's
    // workflow ID cannot be started again
    try {
      return await client.workflow.executeUpdateWithStart(SUBMIT_TURN, {
        updateId: input.id,
        args: [input],
        startWorkflowOperation: new WithStartWorkflowOperation("conversation", {
          workflowId: `chat:${chatId}`,
          taskQueue,
          args: [chatId],
          workflowIdConflictPolicy: "USE_EXISTING",
          workflowIdReusePolicy: "REJECT_DUPLICATE",
        }),
      });
    } catch (error) {
      // Treat a conversation that closed after routing as closed
      if (error instanceof WorkflowExecutionAlreadyStartedError) return false;
      throw error;
    }
  };
}

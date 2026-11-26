// Temporal
import {
  Client,
  Connection,
  WorkflowExecutionAlreadyStartedError,
} from "@temporalio/client";

// Agent
import { TASK_QUEUE, type TurnInput } from "../../agent/types";
import type { receive } from "../../agent/workflows";

/**
 * createTemporalClient connects to the Temporal server to start workflows.
 *
 * TEMPORAL_ADDRESS overrides the local Docker Compose server.
 *
 * @returns The client and its connection; close the connection when finished.
 */
export async function createTemporalClient() {
  const connection = await Connection.connect({
    address: process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233",
  });
  return { connection, client: new Client({ connection }) };
}

/**
 * startReceive durably accepts one input by starting its receive workflow.
 *
 * The workflow ID is input:<input ID>, so a repeated delivery of the same
 * input attaches to the existing workflow instead of routing it again. Only a
 * failed workflow can be started again with the same ID.
 *
 * @param client - The Temporal client.
 * @param input - The text or wake-up to route.
 * @param taskQueue - The worker's task queue; tests pass their own.
 * @returns A handle whose result is the ID of the chat that got the input.
 */
export async function startReceive(
  client: Client,
  input: TurnInput,
  taskQueue = TASK_QUEUE,
) {
  const workflowId = `input:${input.id}`;
  try {
    return await client.workflow.start<typeof receive>("receive", {
      workflowId,
      taskQueue,
      args: [input],
      workflowIdConflictPolicy: "USE_EXISTING",
      workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
    });
  } catch (error) {
    // Attach to the workflow that already accepted this input
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    return client.workflow.getHandle<typeof receive>(workflowId);
  }
}

// Node
import { once } from "node:events";
import type { Server } from "node:http";

// Temporal
import { NativeConnection, Worker } from "@temporalio/worker";
import {
  createTemporalClient,
  startReceive,
} from "./clients/temporal/temporal";

// Database
import { createDatabaseClient } from "./clients/database/database";

// OpenRouter
import { createOpenRouterClient } from "./clients/openrouter/openrouter";

// Linq
import { createLinqClient } from "./clients/linq/linq";
import { createLinqServer } from "./webhooks/linq/linq";

// Agent
import { TASK_QUEUE } from "./agent/types";

// Activities
import { createBeginTurn } from "./activities/begin-turn/begin-turn";
import { createCloseChat } from "./activities/close-chat/close-chat";
import { createFailTurn } from "./activities/fail-turn/fail-turn";
import { createGenerate } from "./activities/generate/generate";
import { createLoadHistory } from "./activities/load-history/load-history";
import { planWakeUp } from "./activities/plan-wake-up/plan-wake-up";
import { createRouteMessage } from "./activities/route-message/route-message";
import { createRunTool } from "./activities/run-tool/run-tool";
import { createSendText } from "./activities/send-text/send-text";
import { createSendTurn } from "./activities/send-turn/send-turn";
import { createUpdateTurn } from "./activities/update-turn/update-turn";

/**
 * main starts Theodore: the Temporal worker and the Linq webhook server.
 *
 * The steps are:
 * 1. Prepare the OpenRouter, Linq, Temporal, and database clients.
 * 2. Build the webhook server, which starts a receive workflow per text.
 * 3. Register the workflows and every activity on the task queue.
 * 4. Listen for webhooks, then run until the worker shuts down.
 *
 * Every connection is closed on the way out, even after a failed start.
 */
async function main(): Promise<void> {
  // Read the settings and prepare the clients
  const model = process.env.OPENROUTER_MODEL || "openai/gpt-5.6-luna";
  const client = createOpenRouterClient();
  const linq = createLinqClient();
  const { client: temporal, connection: clientConnection } =
    await createTemporalClient();
  const db = createDatabaseClient();
  let connection: NativeConnection | undefined;
  let server: Server | undefined;
  try {
    // Start a receive workflow for each accepted text, waiting at most 5 seconds
    server = createLinqServer(linq, async (input) => {
      await clientConnection.withDeadline(Date.now() + 5_000, () =>
        startReceive(temporal, input),
      );
    });

    // Register the workflows and every activity they call
    connection = await NativeConnection.connect({
      address: process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233",
    });
    const worker = await Worker.create({
      connection,
      taskQueue: TASK_QUEUE,
      workflowsPath: require.resolve("./agent/workflows"),
      activities: {
        beginTurn: createBeginTurn(db),
        loadHistory: createLoadHistory(db),
        updateTurn: createUpdateTurn(db),
        failTurn: createFailTurn(db),
        generate: createGenerate(client, model),
        runTool: createRunTool(db),
        routeMessage: createRouteMessage(
          db,
          client,
          process.env.OPENROUTER_ROUTER_MODEL || "typesafe/jev-1.14",
        ),
        sendTurn: createSendTurn(db, temporal),
        closeChat: createCloseChat(db),
        planWakeUp,
        sendText: createSendText(linq),
      },
    });
    console.log(`Worker listening on ${TASK_QUEUE} (${model})`);

    // Listen for Linq webhooks on a valid port
    const port = Number(process.env.LINQ_PORT ?? "3001");
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error("LINQ_PORT must be an integer between 1 and 65535");
    server.listen(port, process.env.LINQ_HOST ?? "127.0.0.1");
    await once(server, "listening");
    console.log(`Linq webhooks listening on port ${port}`);

    // Run workflows and activities until the worker shuts down
    await worker.run();
  } finally {
    // Stop accepting webhooks, then close every connection
    if (server?.listening)
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    await db.destroy();
    await connection?.close();
    await clientConnection.close();
  }
}

// Start the worker and report a startup failure without its stack trace
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

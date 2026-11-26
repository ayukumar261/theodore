// Node
import assert from "node:assert/strict";
import { test } from "node:test";

// Temporal
import { ApplicationFailure } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";

// Linq
import Linq from "@linqapp/sdk";

// Activities
import { createSendText } from "./send-text";

/**
 * activity builds an environment that runs activities as if Temporal
 * scheduled them with the given activity ID in run run-1.
 *
 * @param activityId - The activity ID; a retry keeps the same one.
 * @returns A mock activity environment.
 */
function activity(activityId: string) {
  return new MockActivityEnvironment({
    activityId,
    workflowExecution: { workflowId: "chat:1", runId: "run-1" },
  });
}

test("sends to the Linq chat with a key that only a retry repeats", async () => {
  // Record every request Linq receives
  const requests: Request[] = [];
  const client = new Linq({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({}, { status: 202 });
    },
  });

  // Send one text twice, as a retry would, then a second text
  const sendText = createSendText(client);
  await activity("1").run(sendText, "chat-123", "Let me check.");
  await activity("1").run(sendText, "chat-123", "Let me check.");
  await activity("2").run(sendText, "chat-123", "Here is the time.");

  // The retry repeats the first key; the second text gets its own
  assert.equal(requests.length, 3);
  for (const [index, request] of requests.entries()) {
    assert.equal(
      request.url,
      "https://api.linqapp.com/api/partner/v3/chats/chat-123/messages",
    );
    assert.equal(request.headers.get("Authorization"), "Bearer test-key");
    assert.deepEqual(await request.json(), {
      message: {
        parts: [
          {
            type: "text",
            value: index === 2 ? "Here is the time." : "Let me check.",
          },
        ],
        idempotency_key: `theodore:run-1:${index === 2 ? 2 : 1}`,
      },
    });
  }
});

test("permanent send errors stop retries; temporary errors remain retryable", async () => {
  for (const status of [400, 401, 403, 404, 408, 409, 429, 500]) {
    // Answer every request with this status and a private error body
    const client = new Linq({
      apiKey: "test-key",
      maxRetries: 0,
      fetch: async () =>
        Response.json({ error: "private-provider-details" }, { status }),
    });

    // Only client errors stop retries, and Linq's details stay private
    await assert.rejects(
      activity("1").run(createSendText(client), "chat", "Hello"),
      (error: unknown) => {
        assert.ok(error instanceof ApplicationFailure);
        assert.equal(error.nonRetryable, [400, 401, 403, 404].includes(status));
        assert.ok(!error.message.includes("private-provider-details"));
        return true;
      },
    );
  }
});
